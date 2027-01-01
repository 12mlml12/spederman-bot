const express = require("express");
const { Telegraf, Markup } = require("telegraf");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json({ limit: "7mb" }));

const SITE_ORIGIN = "https://12mlml12.github.io";
const bot = new Telegraf(process.env.BOT_TOKEN);

// Public custom-emoji packs are loaded by the bot itself; the operator does not
// need a Telegram Premium account. If a pack cannot be read, normal text remains safe.
const CUSTOM_EMOJI_PACKS = ["Emoji004_1912SocialMedia", "Taj_Mehyar", "TONEmoji"];
const customEmojiIds = new Map();
function addCustomEmojiEntities(text, extra = {}) {
  if (typeof text !== "string" || customEmojiIds.size === 0) return extra;
  const entities = Array.isArray(extra.entities) ? [...extra.entities] : [];
  let offset = 0;
  for (const glyph of Array.from(text)) {
    const customEmojiId = customEmojiIds.get(glyph);
    if (customEmojiId) entities.push({ type: "custom_emoji", offset, length: glyph.length, custom_emoji_id: customEmojiId });
    offset += glyph.length;
  }
  return entities.length ? { ...extra, entities } : extra;
}
async function loadCustomEmojiPacks() {
  for (const packName of CUSTOM_EMOJI_PACKS) {
    try {
      const set = await bot.telegram.getStickerSet(packName);
      for (const sticker of (set.stickers || [])) {
        if (sticker.emoji && sticker.custom_emoji_id && !customEmojiIds.has(sticker.emoji)) {
          customEmojiIds.set(sticker.emoji, sticker.custom_emoji_id);
        }
      }
      console.log(`Loaded ${set.stickers?.length || 0} custom emoji items from ${packName}.`);
    } catch (error) {
      console.warn(`Could not load custom emoji pack ${packName}:`, error.message);
    }
  }
  console.log(`Custom emoji mappings ready: ${customEmojiIds.size}`);
}

// Customer inline navigation: button taps update the existing bot message and
// keep a per-user screen history so the Back button can restore the previous view.
const customerNavigationStacks = new Map();
bot.use(async (ctx, next) => {
  if (ctx.callbackQuery) {
    const originalReply = ctx.reply.bind(ctx);
    ctx.reply = async (message, extra) => {
      const source = ctx.callbackQuery?.message;
      const replyMarkup = extra?.reply_markup || extra;
      const needsContactKeyboard = Array.isArray(replyMarkup?.keyboard);
      if (source?.text && typeof message === "string" && !needsContactKeyboard) {
        const uid = String(ctx.from?.id || "");
        const isCustomer = ctx.chat?.type === "private" && uid !== String(ADMIN_CHAT_ID || "");
        let nextExtra = extra || {};
        if (isCustomer && replyMarkup?.inline_keyboard) {
          const stack = customerNavigationStacks.get(uid) || [];
          stack.push({ text: source.text, entities: source.entities, reply_markup: source.reply_markup });
          if (stack.length > 20) stack.shift();
          customerNavigationStacks.set(uid, stack);
          const keyboard = replyMarkup.inline_keyboard.map(row => row.slice());
          const hasBack = keyboard.some(row => row.some(button => button.callback_data === "nav:back"));
          if (!hasBack) keyboard.push([{ text: "↩️ بازگشت", callback_data: "nav:back" }]);
          if (extra?.reply_markup) nextExtra = { ...extra, reply_markup: { ...replyMarkup, inline_keyboard: keyboard } };
          else nextExtra = { ...replyMarkup, inline_keyboard: keyboard };
        }
        nextExtra = addCustomEmojiEntities(message, nextExtra);
        try { return await ctx.editMessageText(message, nextExtra); }
        catch (error) {
          if (!/message is not modified/i.test(String(error?.description || error?.message || ""))) throw error;
          return source;
        }
      }
      return originalReply(message, typeof message === "string" && !needsContactKeyboard ? addCustomEmojiEntities(message, extra || {}) : extra);
    };
  }
  return next();
});

// Group isolation: only public TON/Stars quote requests are handled in groups.
// All account panels, shopping flows, menus, callbacks and admin tools stay private.
bot.use(async (ctx, next) => {
  const chatType = ctx.chat?.type;
  if (chatType !== "group" && chatType !== "supergroup") return next();

  const message = String(ctx.message?.text || "").trim();
  if (!message || ctx.from?.is_bot) return;

  // Allow only the explicit group rate commands and plain-text quote requests.
  if (/^\/(?:rates|stars)(?:@\w+)?(?:\s|$)/i.test(message)) return next();
  if (!message.startsWith("/") && typeof extractGroupQuote === "function" && extractGroupQuote(message)) {
    return next();
  }
  return;
});
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID;
const API_SECRET = process.env.API_SECRET;

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin === SITE_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", SITE_ORIGIN);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Secret");
  }
  if (req.method === "OPTIONS") return res.sendStatus(origin === SITE_ORIGIN ? 204 : 403);
  next();
});

app.get("/", (req, res) => res.send("Spider man bot is running"));

const recentRequests = new Map();
app.post("/api/public-orders", requireUser, async (req, res) => {
  try {
    if (req.headers.origin !== SITE_ORIGIN) {
      return res.status(403).json({ error: "Forbidden origin" });
    }

    const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const previous = recentRequests.get(ip) || 0;
    if (now - previous < 8000) return res.status(429).json({ error: "Please wait before sending another order." });
    recentRequests.set(ip, now);

    const { type, details } = req.body || {};
    if (typeof type !== "string" || type.length < 2 || type.length > 100 ||
        !details || typeof details !== "object" || Array.isArray(details) ||
        Object.keys(details).length > 15) {
      return res.status(400).json({ error: "Invalid order" });
    }

    const lines = Object.entries(details).map(([key, value]) =>
      `${String(key).slice(0, 80)}: ${String(value).slice(0, 500)}`
    );
    const id = "SP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
    const profile = publicProfile(req.telegramUser);
    const createdAt = Date.now();
    const order = {
      id, userId: String(profile.id), profile, type,
      details: Object.fromEntries(Object.entries(details).slice(0, 15)
        .map(([k, v]) => [String(k).slice(0, 80), String(v).slice(0, 500)])),
      total: null, status: "pending", createdAt, updatedAt: createdAt,
      statusHistory: [{ status: "pending", at: createdAt }]
    };
    orders.push(order);
    saveOrders();
    const message = `🕷 سفارش جدید Spider Man\n🧾 کد پیگیری: ${id}\n👤 نام: ${[profile.first_name, profile.last_name].filter(Boolean).join(" ") || "ثبت نشده"}\n🆔 آیدی عددی: ${profile.id}\n🔗 یوزرنیم: ${profile.username ? "@" + profile.username : "ندارد"}\n🕒 زمان ثبت: ${new Date(createdAt).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" })}\n\n📦 نوع سفارش: ${type}\n\n${lines.join("\n")}`;
    await bot.telegram.sendMessage(ADMIN_CHAT_ID, message, orderKeyboard(id));
    res.json({ success: true, orderId: id });
  } catch (error) {
    console.error("Order submission failed:", error.message);
    res.status(500).json({ error: "Server error" });
  }
});

// Kept for trusted server-to-server callers; never put API_SECRET in public HTML.
app.post("/api/orders", async (req, res) => {
  if (!API_SECRET || req.headers["x-api-secret"] !== API_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  req.headers.origin = SITE_ORIGIN;
  // Reuse the same validation/notification path via a direct call is intentionally avoided.
  return res.status(410).json({ error: "Use /api/public-orders from the approved website." });
});


// ---------- Telegram account + order history ----------

const DATA_FILE = path.join(process.cwd(), "spider-orders.json");
let orders = [];
try {
  if (fs.existsSync(DATA_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (Array.isArray(parsed)) orders = parsed;
  }
} catch (err) {
  console.error("Could not read order database:", err.message);
}
function saveOrders() {
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(orders, null, 2), "utf8");
  fs.renameSync(tmp, DATA_FILE);
}

const EXTRA_FILE = path.join(process.cwd(), "spider-account-data.json");
let accountData = { balances: {}, topups: [], comments: [], ledger: [], support: [], registrationChallenges: {}, loginTickets: {}, phones: {}, profiles: {}, verified: {}, kycRequests: {}, coupons: {}, couponUsed: {}, broadcastUsers: [], referralBy: {}, referrals: {}, customerClubAwards: {} };
try {
  if (fs.existsSync(EXTRA_FILE)) {
    const saved = JSON.parse(fs.readFileSync(EXTRA_FILE, "utf8"));
    if (saved && typeof saved === "object") accountData = {
      balances: saved.balances || {}, topups: Array.isArray(saved.topups) ? saved.topups : [],
      comments: Array.isArray(saved.comments) ? saved.comments : [],
      ledger: Array.isArray(saved.ledger) ? saved.ledger : [],
      support: Array.isArray(saved.support) ? saved.support : [],
      registrationChallenges: saved.registrationChallenges && typeof saved.registrationChallenges === "object" ? saved.registrationChallenges : {},
      loginTickets: saved.loginTickets && typeof saved.loginTickets === "object" ? saved.loginTickets : {},
      phones: saved.phones && typeof saved.phones === "object" ? saved.phones : {},
      profiles: saved.profiles && typeof saved.profiles === "object" ? saved.profiles : {},
      verified: saved.verified && typeof saved.verified === "object" ? saved.verified : {},
      kycRequests: saved.kycRequests && typeof saved.kycRequests === "object" ? saved.kycRequests : {},
      coupons: saved.coupons && typeof saved.coupons === "object" ? saved.coupons : {},
      couponUsed: saved.couponUsed && typeof saved.couponUsed === "object" ? saved.couponUsed : {},
      broadcastUsers: Array.isArray(saved.broadcastUsers) ? saved.broadcastUsers.map(String) : [],
      referralBy: saved.referralBy && typeof saved.referralBy === "object" ? saved.referralBy : {},
      referrals: saved.referrals && typeof saved.referrals === "object" ? saved.referrals : {},
      customerClubAwards: saved.customerClubAwards && typeof saved.customerClubAwards === "object" ? saved.customerClubAwards : {}
    };
  }
} catch (err) { console.error("Could not read account database:", err.message); }
function saveAccountData() {
  const tmp = EXTRA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(accountData, null, 2), "utf8");
  fs.renameSync(tmp, EXTRA_FILE);
}
function adminDecisionKeyboard(kind, id) {
  return Markup.inlineKeyboard([[
    Markup.button.callback("✅ تأیید", `${kind}:approved:${id}`),
    Markup.button.callback("❌ رد", `${kind}:rejected:${id}`)
  ]]);
}
let tonRateCache = null;
let tonRateCacheAt = 0;
let tonCandleCache = null;
let tonCandleCacheAt = 0;

async function fetchJsonWithTimeout(url, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      headers: { accept: "application/json", "user-agent": "SpiderManStore/1.0" },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
    return await response.json();
  } finally { clearTimeout(timer); }
}

function positiveNumber(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}
function tickerPrice(data) {
  if (Array.isArray(data)) data = data[0];
  return positiveNumber(data?.lastPrice, data?.price, data?.last, data?.close, data?.c, data?.last_price, data?.data?.lastPrice, data?.data?.price);
}
async function tabdealTicker(symbol) {
  const hosts = ["https://api1.tabdeal.org", "https://api.tabdeal.org"];
  let lastError;
  for (const host of hosts) {
    try {
      const data = await fetchJsonWithTimeout(`${host}/r/api/v1/ticker/24hr?symbol=${encodeURIComponent(symbol)}`, 9000);
      const price = tickerPrice(data);
      if (price > 0) return { price, data, host };
      throw new Error(`Tabdeal returned no valid price for ${symbol}`);
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("Tabdeal market data unavailable");
}
async function tabdealOrderbookMid(symbol) {
  const hosts = ["https://api1.tabdeal.org", "https://api.tabdeal.org"];
  let lastError;
  for (const host of hosts) {
    try {
      const data = await fetchJsonWithTimeout(`${host}/r/api/v1/depth?symbol=${encodeURIComponent(symbol)}&limit=5`, 9000);
      const bid = positiveNumber(data?.bids?.[0]?.[0], data?.data?.bids?.[0]?.[0]);
      const ask = positiveNumber(data?.asks?.[0]?.[0], data?.data?.asks?.[0]?.[0]);
      if (bid && ask) return { price: (bid + ask) / 2, host };
      const last = tickerPrice(data);
      if (last) return { price: last, host };
      throw new Error(`Tabdeal order book has no valid prices for ${symbol}`);
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("Tabdeal order book unavailable");
}

async function currentTonToman(force = false) {
  const now = Date.now();
  if (!force && tonRateCache && now - tonRateCacheAt < 10000) return tonRateCache;
  try {
    // اولویت با بازار مستقیم TON/IRT در تبدیل (IRT در بازار اسپات تبدیل به تومان گزارش می‌شود).
    let rateToman = 0, source = "", tonUsd = null, usdtToman = null, marketHost = "";
    let volume24hToman = null, volume24hTon = null;
    try {
      const direct = await tabdealTicker("TONIRT");
      rateToman = Math.round(direct.price);
      source = "Tabdeal TON/IRT";
      marketHost = direct.host;
      const ticker = Array.isArray(direct.data) ? direct.data[0] : direct.data;
      volume24hTon = positiveNumber(ticker?.volume, ticker?.baseVolume, ticker?.vol, ticker?.base_volume);
      volume24hToman = positiveNumber(ticker?.quoteVolume, ticker?.quote_volume, ticker?.turnover, ticker?.quoteAssetVolume);
      if (!volume24hToman && volume24hTon) volume24hToman = Math.round(volume24hTon * rateToman);
    } catch (directError) {
      // اگر بازار مستقیم TON/IRT فعال نبود، TON/USD را با USDT/IRT تبدیل محاسبه می‌کنیم.
      const [coin, usdt] = await Promise.all([
        fetchJsonWithTimeout("https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd", 12000),
        tabdealOrderbookMid("USDTIRT")
      ]);
      tonUsd = positiveNumber(coin?.["the-open-network"]?.usd);
      usdtToman = usdt.price;
      if (!tonUsd || !usdtToman) throw new Error("Tabdeal/TON quote is incomplete");
      rateToman = Math.round(tonUsd * usdtToman);
      source = "CoinGecko TON/USD + Tabdeal USDT/IRT";
      marketHost = usdt.host;
    }
    if (!(rateToman > 0) || !Number.isFinite(rateToman)) throw new Error("Calculated TON/Toman price is invalid");
    if (!tonUsd) {
      try {
        const coin = await fetchJsonWithTimeout("https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd", 9000);
        tonUsd = positiveNumber(coin?.["the-open-network"]?.usd);
      } catch (_) {}
    }
    if (!usdtToman && tonUsd) usdtToman = rateToman / tonUsd;
    const quote = { rateToman, tonUsd, usdtToman, volume24hToman, volume24hTon, updatedAt: Date.now(), stale: false, source, exchange: "Tabdeal", marketHost };
    tonRateCache = quote; tonRateCacheAt = Date.now();
    return quote;
  } catch (error) {
    console.error("TON rate lookup failed:", error.message);
    if (tonRateCache && now - tonRateCacheAt < 5 * 60 * 1000) return { ...tonRateCache, stale: true };
    return null;
  }
}

app.get("/api/ton-rate", async (req, res) => {
  if (req.headers.origin && req.headers.origin !== SITE_ORIGIN) return res.status(403).json({ error: "Forbidden origin" });
  const quote = await currentTonToman(req.query.refresh === "1");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  if (!quote?.rateToman) return res.status(503).json({ success: false, error: "نرخ بازار TON از تبدیل در دسترس نیست؛ چند لحظه بعد دوباره تلاش کن." });
  res.json({ success: true, ...quote, currency: "Toman" });
});

app.get("/api/ton-candles", async (req, res) => {
  if (req.headers.origin && req.headers.origin !== SITE_ORIGIN) return res.status(403).json({ error: "Forbidden origin" });
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  const now = Date.now();
  if (tonCandleCache && now - tonCandleCacheAt < 60000) return res.json({ success: true, ...tonCandleCache });
  try {
    const hosts = ["https://api1.tabdeal.org", "https://api.tabdeal.org"];
    let rows = null, hostUsed = "";
    for (const host of hosts) {
      try {
        const data = await fetchJsonWithTimeout(`${host}/r/api/v1/klines?symbol=TONIRT&interval=1h&limit=168`, 12000);
        if (Array.isArray(data) && data.length > 1) { rows = data; hostUsed = host; break; }
      } catch (_) {}
    }
    if (!rows) {
      // Fallback: global TON hourly history converted using the latest Tabdeal USDT/IRT quote.
      const [history, fx] = await Promise.all([
        fetchJsonWithTimeout("https://api.coingecko.com/api/v3/coins/the-open-network/market_chart?vs_currency=usd&days=7&interval=hourly", 15000),
        tabdealOrderbookMid("USDTIRT")
      ]);
      const points = Array.isArray(history?.prices) ? history.prices : [];
      if (points.length < 2) throw new Error("TON history unavailable");
      rows = [];
      for (let i = 1; i < points.length; i++) {
        const open = Number(points[i - 1][1]) * fx.price;
        const close = Number(points[i][1]) * fx.price;
        if (open > 0 && close > 0) rows.push([Number(points[i][0]), open, Math.max(open, close), Math.min(open, close), close]);
      }
      hostUsed = "CoinGecko + Tabdeal USDT/IRT";
    }
    const candles = rows.map(row => {
      if (!Array.isArray(row)) return null;
      const time = Number(row[0]);
      const open = Number(row[1]), high = Number(row[2]), low = Number(row[3]), close = Number(row[4]);
      if (![time, open, high, low, close].every(Number.isFinite) || Math.min(open, high, low, close) <= 0) return null;
      return { time: time > 1e12 ? Math.floor(time / 1000) : time, open, high, low, close };
    }).filter(Boolean).slice(-168);
    if (candles.length < 2) throw new Error("Not enough valid candle data");
    tonCandleCache = { candles, source: hostUsed.includes("CoinGecko") ? hostUsed : "Tabdeal TON/IRT" };
    tonCandleCacheAt = Date.now();
    res.json({ success: true, ...tonCandleCache });
  } catch (error) {
    console.error("TON candle lookup failed:", error.message);
    if (tonCandleCache) return res.json({ success: true, ...tonCandleCache, stale: true });
    res.status(503).json({ success: false, error: "نمودار قیمت TON موقتاً در دسترس نیست." });
  }
});

function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex")); }
  catch (_) { return false; }
}
function verifyTelegramLogin(data) {
  if (!data || typeof data !== "object" || typeof data.hash !== "string") return false;
  const authDate = Number(data.auth_date);
  if (!Number.isFinite(authDate) || Math.abs(Date.now() / 1000 - authDate) > 86400) return false;
  const check = Object.keys(data).filter(k => k !== "hash" && data[k] !== undefined)
    .sort().map(k => `${k}=${data[k]}`).join("\n");
  const secret = crypto.createHash("sha256").update(process.env.BOT_TOKEN).digest();
  const expected = crypto.createHmac("sha256", secret).update(check).digest("hex");
  return safeEqualHex(expected, data.hash);
}
function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", API_SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}
function readToken(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac("sha256", API_SECRET).update(parts[0]).digest("base64url");
  const a = Buffer.from(parts[1]), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    return payload.exp > Date.now() ? payload : null;
  } catch (_) { return null; }
}
function requireUser(req, res, next) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  const user = readToken(token);
  if (!user?.id) return res.status(401).json({ error: "برای ادامه وارد حساب تلگرام شو." });
  req.telegramUser = user;
  next();
}

// One-time ticket generated by the bot after the user has shared their own phone number.
app.post("/api/auth/bot/consume", (req, res) => {
  if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({ error: "Forbidden origin" });
  const ticket = String(req.body?.ticket || "");
  const entry = accountData.loginTickets[ticket];
  if (!entry || entry.expiresAt < Date.now()) return res.status(401).json({ error: "لینک ورود منقضی شده یا قبلاً استفاده شده است." });
  delete accountData.loginTickets[ticket];
  saveAccountData();
  const token = signToken({ ...entry.profile, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  res.json({ success: true, token, user: entry.profile });
});

// ---------- Customer club medals and durable rewards ----------
const CUSTOMER_MEDALS = [
  { id:"first_step", title:"اولین قدم", icon:"🕸️", description:"اولین سفارش موفق", threshold:1, rewardText:"کد تخفیف ۵٪", rewardType:"percent_coupon", rewardValue:5 },
  { id:"steady_customer", title:"مشتری ثابت", icon:"🛍️", description:"۵ سفارش موفق", threshold:5, rewardText:"۲۰٬۰۰۰ تومان اعتبار", rewardType:"credit", rewardValue:20000 },
  { id:"gift_collector", title:"کلکسیونر گیفت", icon:"🎁", description:"خرید ۱۰ گیفت موفق", threshold:10, rewardText:"یک گیفت ۲۵ استارزی", rewardType:"gift_claim", rewardValue:25, metric:"gifts" },
  { id:"versatile", title:"همه‌فن‌حریف", icon:"🌟", description:"خرید از ۳ دسته خدمات", threshold:3, rewardText:"۳۰٬۰۰۰ تومان اعتبار", rewardType:"credit", rewardValue:30000, metric:"categories" },
  { id:"loyal_spider", title:"وفادار اسپایدر", icon:"🕷️", description:"۱۵ سفارش موفق", threshold:15, rewardText:"۷۵٬۰۰۰ تومان اعتبار", rewardType:"credit", rewardValue:75000 },
  { id:"diamond_spider", title:"اسپایدر الماس", icon:"💎", description:"۳۰ سفارش موفق", threshold:30, rewardText:"۲۰۰٬۰۰۰ تومان اعتبار", rewardType:"credit", rewardValue:200000 }
];
function classifyClubOrder(order) {
  const type = String(order?.type || "");
  const items = Array.isArray(order?.items) ? order.items : [];
  const itemText = items.map(x => x?.name || "").join(" ");
  const source = `${type} ${itemText}`.toLowerCase();
  if (/(?:^|[^a-z])ton(?:$|[^a-z])|فروش ton|خرید ton/.test(source)) return { excluded:true, category:null, gifts:0 };
  if (/gift|گیفت/.test(source)) {
    const giftQty = items.reduce((sum,item) => /gift|گیفت/.test(String(item?.name || "").toLowerCase()) ? sum + Math.max(1, Number(item?.quantity || 1)) : sum, 0);
    return { excluded:false, category:"gift", gifts:Math.max(1, giftQty) };
  }
  if (/star|استار/.test(source)) return { excluded:false, category:"stars", gifts:0 };
  if (/premium|پرمیوم/.test(source)) return { excluded:false, category:"premium", gifts:0 };
  if (/wallet|ولت/.test(source)) return { excluded:false, category:"wallet", gifts:0 };
  return { excluded:false, category:"other", gifts:0 };
}
function customerClubProgress(userId) {
  const completed = orders.filter(o => String(o?.userId) === String(userId) && o.status === "completed");
  const eligible = completed.map(classifyClubOrder).filter(x => !x.excluded);
  const gifts = eligible.reduce((sum,x) => sum + x.gifts, 0);
  const categories = [...new Set(eligible.map(x => x.category).filter(Boolean))];
  const metrics = { orders:eligible.length, gifts, categories:categories.length };
  const awards = accountData.customerClubAwards?.[String(userId)] || {};
  return CUSTOMER_MEDALS.map(medal => {
    const progress = medal.metric === "gifts" ? metrics.gifts : medal.metric === "categories" ? metrics.categories : metrics.orders;
    const award = awards[medal.id] || null;
    return { id:medal.id, title:medal.title, icon:medal.icon, description:medal.description,
      progress:Math.min(progress, medal.threshold), threshold:medal.threshold, unlocked:progress >= medal.threshold,
      earned:Boolean(award), earnedAt:award?.awardedAt || null, rewardText:medal.rewardText,
      rewardStatus:award?.rewardStatus || null, rewardCode:award?.rewardCode || null };
  });
}
function awardCustomerClub(userId) {
  const uid = String(userId || "");
  if (!uid) return [];
  accountData.customerClubAwards ||= {};
  accountData.customerClubAwards[uid] ||= {};
  const completed = orders.filter(o => String(o?.userId) === uid && o.status === "completed");
  const eligible = completed.map(classifyClubOrder).filter(x => !x.excluded);
  const metrics = { orders:eligible.length, gifts:eligible.reduce((sum,x) => sum+x.gifts,0), categories:new Set(eligible.map(x=>x.category).filter(Boolean)).size };
  const newlyAwarded = [];
  const balanceBefore = Number(accountData.balances[uid] || 0);
  const ledgerLength = accountData.ledger.length;
  const couponCodes = [];
  for (const medal of CUSTOMER_MEDALS) {
    const progress = medal.metric === "gifts" ? metrics.gifts : medal.metric === "categories" ? metrics.categories : metrics.orders;
    if (progress < medal.threshold || accountData.customerClubAwards[uid][medal.id]) continue;
    const award = { awardedAt:Date.now(), rewardStatus:"granted" };
    if (medal.rewardType === "credit") {
      accountData.balances[uid] = Number(accountData.balances[uid] || 0) + medal.rewardValue;
      accountData.ledger.push({ id:"CL"+crypto.randomBytes(8).toString("hex").toUpperCase(), userId:uid, type:"customer_club_reward", amount:medal.rewardValue, description:`جایزه مدال ${medal.title}`, createdAt:Date.now() });
    } else if (medal.rewardType === "percent_coupon") {
      let code;
      do { code = `SPIDER5-${crypto.randomBytes(3).toString("hex").toUpperCase()}`; } while (accountData.coupons[code]);
      accountData.coupons[code] = { code, amount:medal.rewardValue, percent:true, maxUses:1, used:0, active:true, createdAt:Date.now(), createdBy:"customer_club", ownerUserId:uid };
      award.rewardCode = code;
      couponCodes.push(code);
    } else if (medal.rewardType === "gift_claim") {
      award.rewardStatus = "pending_delivery";
      award.rewardText = medal.rewardText;
    }
    accountData.customerClubAwards[uid][medal.id] = award;
    newlyAwarded.push({ medal, award });
  }
  if (!newlyAwarded.length) return [];
  try { saveAccountData(); }
  catch (error) {
    accountData.balances[uid] = balanceBefore;
    accountData.ledger.length = ledgerLength;
    for (const {medal} of newlyAwarded) delete accountData.customerClubAwards[uid][medal.id];
    for (const code of couponCodes) delete accountData.coupons[code];
    throw error;
  }
  return newlyAwarded;
}

// Account balance, top-ups and moderated public comments.
app.get("/api/account/summary", requireUser, (req, res) => {
  const id = String(req.telegramUser.id);
  try {
    const newlyAwarded = awardCustomerClub(id);
    for (const {medal,award} of newlyAwarded) if (award.rewardStatus === "pending_delivery") {
      bot.telegram.sendMessage(ADMIN_CHAT_ID, `🎁 جایزه مدال آماده تحویل است\nکاربر: ${id}\nمدال: ${medal.title}\nجایزه: یک گیفت ۲۵ استارزی`).catch(error => console.error("Club gift admin notification failed:", error.message));
    }
  } catch (error) { console.error("Customer club sync failed:", error.message); }
  res.json({
    success: true, balance: Number(accountData.balances[id] || 0),
    customerClub: { medals: customerClubProgress(id) },
    verified: Boolean(accountData.verified[id]),
    topups: accountData.topups.filter(x => x.userId === id)
      .sort((a,b) => b.createdAt-a.createdAt)
      .map(({id,method,amountLabel,status,createdAt}) => ({id,method,amountLabel,status,createdAt}))
  });
});
app.get("/api/account/ledger", requireUser, (req, res) => {
  const uid = String(req.telegramUser.id);
  res.json({ success: true, entries: accountData.ledger.filter(x => x.userId === uid).sort((a,b) => b.createdAt-a.createdAt).slice(0,100) });
});
app.post("/api/support", requireUser, async (req, res) => {
  try {
    if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({error:"Forbidden origin"});
    const message = String(req.body?.message || "").trim();
    if (message.length < 5 || message.length > 1500) return res.status(400).json({error:"متن درخواست باید بین ۵ تا ۱۵۰۰ کاراکتر باشد."});
    const profile = publicProfile(req.telegramUser);
    const id = "SPT" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
    const ticket = {id,userId:String(profile.id),profile,message,status:"open",createdAt:Date.now()};
    accountData.support.push(ticket); saveAccountData();
    await bot.telegram.sendMessage(ADMIN_CHAT_ID, `☎️ درخواست پشتیبانی جدید
کد: ${id}
کاربر: ${profile.username ? "@"+profile.username : profile.id}

${message}`);
    res.json({success:true,id});
  } catch(e) { console.error("Support request failed:",e.message); res.status(500).json({error:"ارسال درخواست پشتیبانی ناموفق بود."}); }
});

app.get("/api/comments", (req, res) => {
  if (req.headers.origin && req.headers.origin !== SITE_ORIGIN) return res.status(403).json({ success:false, error:"Forbidden origin" });
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  try {
    const comments = accountData.comments.filter(c => c.status === "approved")
      .sort((a,b) => b.createdAt-a.createdAt).slice(0,100)
      .map(c => ({name:c.name,text:c.text,createdAt:c.createdAt}));
    return res.json({ success:true, comments, count:comments.length });
  } catch (error) {
    console.error("Public comments read failed:", error.message);
    return res.status(500).json({ success:false, error:"دریافت نظرات موقتاً انجام نشد." });
  }
});
app.post("/api/comments", requireUser, async (req, res) => {
  try {
    if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({error:"Forbidden origin"});
    const text = String(req.body?.text || "").trim();
    if (text.length < 3 || text.length > 700) return res.status(400).json({error:"متن نظر باید بین ۳ تا ۷۰۰ کاراکتر باشد."});
    const profile = publicProfile(req.telegramUser);
    const id = "CM" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
    const comment = {id,userId:String(profile.id),name:[profile.first_name,profile.last_name].filter(Boolean).join(" ") || "کاربر",text,status:"pending",createdAt:Date.now()};
    accountData.comments.push(comment);
    try { saveAccountData(); } catch (saveError) { accountData.comments.pop(); throw saveError; }
    await bot.telegram.sendMessage(ADMIN_CHAT_ID,
      `💬 نظر جدید برای بررسی\n👤 ${comment.name} ${profile.username ? "(@" + profile.username + ")" : ""}\n🆔 ${profile.id}\n\n${text}`,
      adminDecisionKeyboard("comment",id));
    res.json({success:true,id});
  } catch(e) { console.error("Comment submit failed:",e.message); res.status(500).json({error:"ارسال نظر انجام نشد."}); }
});
async function sendTopupNotification(topup, receiptBuffer = null, receiptFileId = null) {
  const message = `💳 درخواست افزایش موجودی
🧾 کد: ${topup.id}
👤 نام: ${[topup.profile.first_name, topup.profile.last_name].filter(Boolean).join(" ") || "ثبت نشده"}
🆔 آیدی عددی: ${topup.userId}
🔗 یوزرنیم: ${topup.profile.username ? "@" + topup.profile.username : "ندارد"}
🕒 زمان ثبت: ${new Date(topup.createdAt).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" })}
روش: ${topup.method === "card" ? "کارت‌به‌کارت" : "TON"}
مبلغ: ${topup.amountLabel}
معادل شارژ حساب در صورت تأیید: ${Number(topup.amountToman).toLocaleString("fa-IR")} تومان
${topup.note ? "توضیحات: " + topup.note : ""}

⚠️ با تأیید این درخواست دقیقاً همین مبلغ تومانی به موجودی کاربر اضافه می‌شود. ابتدا تراکنش را بررسی کن.`;

  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      if (receiptFileId || receiptBuffer) {
        await bot.telegram.sendPhoto(
          ADMIN_CHAT_ID,
          receiptFileId || { source: receiptBuffer, filename: `receipt-${topup.id}.jpg` },
          { caption: message, ...adminDecisionKeyboard("topup", topup.id) }
        );
      } else {
        await bot.telegram.sendMessage(ADMIN_CHAT_ID, message, adminDecisionKeyboard("topup", topup.id));
      }
      topup.adminNotifiedAt = Date.now();
      topup.adminNotifyError = null;
      saveAccountData();
      return true;
    } catch (error) {
      lastError = error;
      console.error(`Top-up admin notification attempt ${attempt} failed:`, error.message);
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 900 * attempt));
    }
  }

  // اگر ارسال عکس به تلگرام مشکل داشت، متن و دکمه‌ها را جداگانه می‌فرستیم.
  if (receiptBuffer || receiptFileId) {
    try {
      await bot.telegram.sendMessage(
        ADMIN_CHAT_ID,
        `⚠️ ارسال تصویر رسید ناموفق بود؛ اطلاعات رسید در سرور ذخیره شده و از دستور /pendingtopups می‌توان دوباره ارسالش کرد.\n\n${message}\n\nخطای ارسال عکس: ${String(lastError?.message || "unknown").slice(0, 250)}`,
        adminDecisionKeyboard("topup", topup.id)
      );
      topup.adminNotifiedAt = Date.now();
      topup.adminNotifyError = "Photo upload failed; text notification delivered.";
      saveAccountData();
      return true;
    } catch (fallbackError) {
      lastError = fallbackError;
    }
  }

  topup.adminNotifyError = String(lastError?.message || "Unknown Telegram notification error").slice(0, 500);
  saveAccountData();
  console.error("Top-up notification could not be delivered:", topup.id, topup.adminNotifyError);
  return false;
}

app.post("/api/topups", requireUser, async (req, res) => {
  try {
    if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({error:"Forbidden origin"});
    const body = req.body || {}, method = body.method;
    if (!["card","ton"].includes(method)) return res.status(400).json({error:"روش افزایش موجودی نامعتبر است."});
    const profile = publicProfile(req.telegramUser);
    const id = "TP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
    let amountToman = 0, amountLabel = "", note = "", receiptBuffer = null;

    if (method === "card") {
      const uid = String(req.telegramUser.id);
      amountToman = Math.round(Number(body.amountToman));
      if (!Number.isFinite(amountToman) || amountToman < 1000 || amountToman > 4000000) {
        return res.status(400).json({error:"مبلغ کارت‌به‌کارت باید حداقل ۱٬۰۰۰ تومان و حداکثر ۴٬۰۰۰٬۰۰۰ تومان باشد."});
      }
      const remaining = Math.max(0, cardTopupDailyLimit(uid) - cardTopupUsedToday(uid));
      if (amountToman > remaining) return res.status(403).json({error:`سقف باقی‌مانده کارت‌به‌کارت امروز شما ${remaining.toLocaleString("fa-IR")} تومان است. برای افزایش سقف روزانه تا ۴٬۰۰۰٬۰۰۰ تومان، احراز هویت لازمه.`});
      const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.receipt || ""));
      if (!match) return res.status(400).json({error:"تصویر رسید معتبر نیست؛ فقط JPG، PNG یا WEBP."});
      receiptBuffer = Buffer.from(match[2],"base64");
      if (!receiptBuffer.length || receiptBuffer.length > 4*1024*1024) {
        return res.status(400).json({error:"حجم رسید باید کمتر از ۴ مگابایت باشد."});
      }
      amountLabel = amountToman.toLocaleString("fa-IR") + " تومان";
      note = String(body.note || "").slice(0,500);
    } else {
      const amountTon = Number(body.amountTon);
      if (!Number.isFinite(amountTon) || amountTon <= 0 || amountTon > 100000) {
        return res.status(400).json({error:"مقدار TON معتبر نیست."});
      }
      const rate = await currentTonToman();
      if (!rate) return res.status(503).json({error:"دریافت نرخ TON ممکن نشد؛ کمی بعد دوباره تلاش کن."});
      amountToman = Math.round(amountTon * rate.rateToman);
      amountLabel = `${amountTon} TON (حدود ${amountToman.toLocaleString("fa-IR")} تومان)`;
      note = `TX: ${String(body.txHash || "ارائه نشده").slice(0,180)} | Memo خالی`;
    }

    const topup = {
      id, userId:String(profile.id), profile, method, amountToman, amountLabel, note,
      status:"pending", createdAt:Date.now(), adminNotifiedAt:null, adminNotifyError:null,
      receiptMime: method === "card" ? String(body.receipt).match(/^data:image\/(jpeg|png|webp);base64,/)?.[1] : null,
      receiptBase64: method === "card" ? String(body.receipt).split(",")[1] : null
    };
    accountData.topups.push(topup);
    saveAccountData();

    // ثبت درخواست از ارسال پیام تلگرام مستقل است؛ قطعی تلگرام نباید باعث ثبت دوباره یا خطای کاذب برای مشتری شود.
    res.json({
      success:true, id, status:"pending", amountToman,
      adminNotified: false,
      notificationMessage: "درخواست ثبت شد؛ تصویر رسید در حال ارسال برای مدیریت است.",
      amountTon:method === "ton" ? Number(body.amountTon) : null,
      rateToman:method === "ton" ? Math.round(amountToman / Number(body.amountTon)) : null
    });
    setImmediate(() => sendTopupNotification(topup, receiptBuffer).catch(err => console.error("Queued top-up notification failed:", err.message)));
  } catch(error) {
    console.error("Top-up submit failed:", error.message);
    res.status(500).json({error:"ثبت درخواست افزایش موجودی انجام نشد."});
  }
});

function publicProfile(user) {
  return {
    id: String(user.id),
    first_name: String(user.first_name || ""),
    last_name: String(user.last_name || ""),
    username: String(user.username || ""),
    photo_url: String(user.photo_url || "")
  };
}
function orderKeyboard(id, status = "pending") {
  if (status === "pending" || status === "processing" || status === "shipped") return Markup.inlineKeyboard([[
    Markup.button.callback("❌ رد سفارش و عودت وجه", `order:rejected:${id}`),
    Markup.button.callback("✅ تکمیل شد", `order:completed:${id}`)
  ]]);
  return Markup.inlineKeyboard([]);
}

app.get("/api/account", requireUser, (req, res) => {
  res.json({ success: true, user: publicProfile(req.telegramUser) });
});
app.get("/api/account/profile-photo", requireUser, async (req, res) => {
  try {
    const photos = await bot.telegram.getUserProfilePhotos(Number(req.telegramUser.id), 0, 1);
    const sizes = photos?.photos?.[0] || [];
    const photo = sizes.slice().sort((a,b) => (a.width*a.height)-(b.width*b.height)).pop();
    if (!photo?.file_id) return res.json({ success:true, photoData:null });
    const fileUrl = await bot.telegram.getFileLink(photo.file_id);
    const response = await fetch(fileUrl, { signal:AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Telegram photo HTTP ${response.status}`);
    const type = response.headers.get("content-type") || "image/jpeg";
    if (!type.startsWith("image/")) throw new Error("Telegram profile photo was not an image");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new Error("Profile photo size is invalid");
    res.setHeader("Cache-Control", "private, max-age=300");
    return res.json({ success:true, photoData:`data:${type};base64,${bytes.toString("base64")}` });
  } catch (error) {
    console.warn("Profile photo lookup failed:", error.message);
    return res.json({ success:true, photoData:null });
  }
});

// Referral tracking is informational only; no commissions or monetary rewards are issued.
app.get("/api/account/referrals", requireUser, (req, res) => {
  const uid = String(req.telegramUser.id);
  const invitedIds = Array.isArray(accountData.referrals[uid]) ? accountData.referrals[uid] : [];
  const registered = invitedIds.filter(id => Boolean(accountData.phones[String(id)]));
  const earnedToman = accountData.ledger.filter(entry => entry.type === "referral_commission" && String(entry.userId) === uid)
    .reduce((sum, entry) => sum + Math.max(0, Number(entry.amount || 0)), 0);
  const botUsername = "spider_mana_bot";
  res.setHeader("Cache-Control", "no-store");
  res.json({ success: true, total: invitedIds.length, registered: registered.length, earnedToman,
    link: `https://t.me/${botUsername}?start=ref_${uid}` });
});

app.get("/api/my-orders", requireUser, (req, res) => {
  const mine = orders.filter(o => String(o.userId) === String(req.telegramUser.id))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(({ id, type, details, items, total, status, paymentMethod, paymentStatus, statusHistory, createdAt, updatedAt }) =>
      ({ id, type, details, items, total, status, paymentMethod, paymentStatus, statusHistory, createdAt, updatedAt }));
  res.json({ success: true, orders: mine });
});

// Public, privacy-safe feed for the website's recent-orders ticker.
// Only paid or completed orders are eligible; customer identity and order details never leave the server.
app.get("/api/recent-orders", (req, res) => {
  if (req.headers.origin && req.headers.origin !== SITE_ORIGIN) {
    return res.status(403).json({ success: false, error: "Forbidden origin" });
  }
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  try {
    const toText = value => typeof value === "string" || typeof value === "number" ? String(value) : "";
    const publicOrders = orders
      .filter(order => order && (order.status === "completed" || order.paymentStatus === "paid"))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, 20)
      .map(order => {
        const itemNames = Array.isArray(order.items) ? order.items.map(item => toText(item?.name).trim()).filter(Boolean) : [];
        const detailText = Object.entries(order.details || {}).map(([key, value]) => `${key} ${toText(value)}`).join(" ");
        const searchable = `${toText(order.type)} ${itemNames.join(" ")} ${detailText}`.toLowerCase();
        let type = "سفارش";
        if (/star|استار/.test(searchable)) type = "استارز";
        else if (/gift|گیفت/.test(searchable)) type = "گیفت";
        else if (/premium|پرمیوم/.test(searchable)) type = "پرمیوم";
        else if (/(?:^|[^a-z])ton(?:$|[^a-z])/.test(searchable)) type = "TON";

        let quantity = null;
        // Prefer explicit Stars/amount values in order details (e.g. 700 Stars).
        const starMatch = searchable.match(/(?:استارز?|stars?)[^0-9۰-۹٠-٩]{0,24}([0-9۰-۹٠-٩][0-9۰-۹٠-٩,٬.]*)|([0-9۰-۹٠-٩][0-9۰-۹٠-٩,٬.]*)\s*(?:استارز?|stars?)/i);
        if (starMatch) {
          const raw = starMatch[1] || starMatch[2];
          quantity = Number(raw.replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[٬,.]/g, ""));
        }
        if (!(Number.isFinite(quantity) && quantity > 0)) {
          const amountEntry = Object.entries(order.details || {}).find(([key]) => /مقدار|تعداد|quantity|amount|stars?/i.test(key));
          if (amountEntry) {
            const match = toText(amountEntry[1]).match(/[0-9۰-۹٠-٩]+(?:[.,٬][0-9۰-۹٠-٩]+)*/);
            if (match) quantity = Number(match[0].replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[.,٬]/g, ""));
          }
        }
        if (!(Number.isFinite(quantity) && quantity > 0) && Array.isArray(order.items) && order.items.length === 1) {
          const item = order.items[0];
          const namedAmount = toText(item?.name).match(/([0-9۰-۹٠-٩][0-9۰-۹٠-٩,٬.]*)\s*(?:استارز?|stars?|ton)/i);
          if (namedAmount) quantity = Number(namedAmount[1].replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[٬,.]/g, ""));
          else if (type === "گیفت") quantity = Number(item?.quantity || 1);
        }
        const displayItemNames = itemNames.slice(0, 3);
        const giftDetail = Object.entries(order.details || {}).find(([key,value]) => /گیفت|gift|محصول|آیتم/i.test(key) && toText(value).trim());
        const candidateName = (displayItemNames.length ? displayItemNames.join("، ") : toText(giftDetail?.[1] || "")).trim();
        const productName = candidateName && candidateName.length <= 72 ? candidateName : type;
        return {
          type,
          productName,
          quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : null,
          createdAt: Number(order.createdAt || 0)
        };
      });
    return res.json({ success: true, orders: publicOrders });
  } catch (error) {
    console.error("Recent orders feed failed:", error.message);
    return res.status(500).json({ success: false, error: "Recent orders are temporarily unavailable." });
  }
});

app.post("/api/account/orders", requireUser, async (req, res) => {
  try {
    if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({ error: "Forbidden origin" });
    const { items, details = {}, paymentMethod = "balance" } = req.body || {};
    if (paymentMethod !== "balance") return res.status(400).json({error:"روش پرداخت نامعتبر است."});
    if (!Array.isArray(items) || items.length < 1 || items.length > 30 ||
        !details || typeof details !== "object" || Array.isArray(details)) {
      return res.status(400).json({ error: "سبد خرید یا اطلاعات سفارش معتبر نیست." });
    }
    const cleanItems = items.map(item => ({
      name: String(item?.name || "").slice(0, 100),
      quantity: Math.max(1, Math.min(999, Number(item?.quantity) || 1)),
      price: Math.max(0, Math.min(1e12, Number(item?.price) || 0)),
      productDetails: {
        username: String(item?.productDetails?.username || "").slice(0, 40),
        phone: String(item?.productDetails?.phone || "").slice(0, 24)
      }
    }));
    if (cleanItems.some(x => !x.name || x.price <= 0)) return res.status(400).json({ error: "اطلاعات یا قیمت محصول نامعتبر است." });
    const total = cleanItems.reduce((sum, x) => sum + x.price * x.quantity, 0);
    if (!Number.isSafeInteger(total) || total <= 0) return res.status(400).json({error:"مبلغ سفارش معتبر نیست."});
    const profile = publicProfile(req.telegramUser), uid = String(profile.id);
    const balance = Number(accountData.balances[uid] || 0);
    if (balance < total) return res.status(402).json({error:`موجودی کافی نیست. موجودی فعلی ${balance.toLocaleString("fa-IR")} تومان و مبلغ سفارش ${total.toLocaleString("fa-IR")} تومان است.`});
    const id = "SP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
    const now = Date.now();
    const order = { id, userId:uid, profile, type:"سفارش سبد خرید", items:cleanItems,
      details:Object.fromEntries(Object.entries(details).slice(0,15).map(([k,v])=>[String(k).slice(0,80),String(v).slice(0,500)])),
      total, paymentMethod:"balance", paymentStatus:"paid", status:"pending", createdAt:now, updatedAt:now,
      statusHistory:[{status:"pending",at:now}] };
    // Debit and ledger entry are persisted together before confirming the order.
    accountData.balances[uid] = balance - total;
    accountData.ledger.push({id:"LD"+id,userId:uid,type:"purchase",amount:-total,orderId:id,description:"پرداخت سفارش از موجودی",createdAt:now});
    orders.push(order);
    try { saveAccountData(); saveOrders(); }
    catch (persistError) { accountData.balances[uid] = balance; accountData.ledger.pop(); orders.pop(); throw persistError; }
    const lines = cleanItems.map(x => `• ${x.name} × ${x.quantity} — ${(x.price*x.quantity).toLocaleString("fa-IR")} تومان${x.productDetails.username || x.productDetails.phone ? `\n   تلگرام: ${x.productDetails.username || "ثبت نشده"}\n   تلفن: ${x.productDetails.phone || "ثبت نشده"}` : ""}`);
    const detailLines = Object.entries(order.details || {}).map(([key, value]) => `• ${key}: ${value}`).join("\n");
    const message = `🕷 سفارش جدید ${id}\n👤 نام: ${[profile.first_name, profile.last_name].filter(Boolean).join(" ") || "ثبت نشده"}\n🆔 آیدی عددی: ${profile.id}\n🔗 یوزرنیم: ${profile.username ? "@"+profile.username : "ندارد"}\n🕒 زمان ثبت: ${new Date(now).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" })}\n\n📦 محصولات:\n${lines.join("\n")}\n\n📝 اطلاعات تکمیلی:\n${detailLines || "ثبت نشده"}\n\n💰 مبلغ پرداخت‌شده از کیف پول سایت: ${total.toLocaleString("fa-IR")} تومان\n📌 وضعیت: در انتظار آماده‌سازی`;
    try { await bot.telegram.sendMessage(ADMIN_CHAT_ID, message, orderKeyboard(id,"pending")); }
    catch (notifyError) { console.error("Admin notification failed:", notifyError.message); }
    res.json({success:true,order:{id,status:order.status,total,balance:accountData.balances[uid],paymentStatus:"paid"}});
  } catch (error) {
    console.error("Authenticated order failed:", error.message);
    res.status(500).json({ error: "ثبت سفارش انجام نشد." });
  }
});


bot.action(/^(topup|comment):(approved|rejected):([A-Za-z0-9]+)$/, async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  const [,kind,status,id] = ctx.match;
  if (kind === "topup") {
    const item = accountData.topups.find(x => x.id === id);
    if (!item) return ctx.answerCbQuery("درخواست پیدا نشد.");
    if (item.status !== "pending") return ctx.answerCbQuery("این درخواست قبلاً بررسی شده است.");
    item.status = status;
    if (status === "approved") {
      const uid = String(item.userId);
      accountData.balances[uid] = Number(accountData.balances[uid] || 0) + Number(item.amountToman || 0);
      accountData.ledger.push({id:"TP"+item.id,userId:uid,type:"topup",amount:Number(item.amountToman||0),description:"افزایش موجودی تأییدشده",createdAt:Date.now()});
    }
    saveAccountData();
    await ctx.answerCbQuery(status === "approved" ? "موجودی تأیید و شارژ شد" : "درخواست رد شد");
    await ctx.editMessageReplyMarkup();
    await bot.telegram.sendMessage(item.userId, status === "approved"
      ? `✅ درخواست افزایش موجودی شما تأیید شد.\nمبلغ شارژشده: ${Number(item.amountToman).toLocaleString("fa-IR")} تومان`
      : "❌ درخواست افزایش موجودی شما تأیید نشد. برای پیگیری با پشتیبانی تماس بگیر.");
  } else {
    const item = accountData.comments.find(x => x.id === id);
    if (!item) return ctx.answerCbQuery("نظر پیدا نشد.");
    if (item.status !== "pending") return ctx.answerCbQuery("این نظر قبلاً بررسی شده است.");
    item.status = status; saveAccountData();
    await ctx.answerCbQuery(status === "approved" ? "نظر منتشر شد" : "نظر رد شد");
    await ctx.editMessageReplyMarkup();
    await bot.telegram.sendMessage(item.userId, status === "approved"
      ? "✅ نظر شما تأیید و در سایت منتشر شد."
      : "❌ نظر شما توسط مدیریت تأیید نشد.");
  }
});

function applyReferralCommission(order, now = Date.now()) {
  const type = String(order.type || "");
  // TON purchases/sales are explicitly excluded from the referral program.
  if (/\bTON\b/i.test(type) || type.includes("TON")) {
    order.referralCommissionProcessedAt = now;
    order.referralCommissionSkippedReason = "ton_excluded";
    return 0;
  }
  const buyerId = String(order.userId || "");
  const referrerId = String(accountData.referralBy?.[buyerId] || "");
  if (!buyerId || !referrerId || referrerId === buyerId) {
    order.referralCommissionProcessedAt = now;
    order.referralCommissionSkippedReason = "no_referrer";
    return 0;
  }
  if (order.costTotal === null || order.costTotal === undefined) {
    order.referralCommissionProcessedAt = now;
    order.referralCommissionSkippedReason = "missing_cost_basis";
    return 0;
  }
  const cost = Number(order.costTotal);
  if (!Number.isSafeInteger(cost) || cost < 0) {
    order.referralCommissionProcessedAt = now;
    order.referralCommissionSkippedReason = "missing_cost_basis";
    return 0;
  }
  const total = Math.max(0, Number(order.total || 0));
  const profit = Math.max(0, total - cost);
  const commission = Math.round(profit * 0.05);
  const existing = accountData.ledger.find(entry => entry.type === "referral_commission" && entry.orderId === order.id);
  if (existing) {
    order.referrerId = String(existing.userId);
    order.profitTotal = profit;
    order.referralCommissionAmount = Number(existing.amount || 0);
    order.referralCommissionProcessedAt = Number(existing.createdAt || now);
    return order.referralCommissionAmount;
  }
  order.referrerId = referrerId;
  order.profitTotal = profit;
  order.referralCommissionRate = 0.05;
  order.referralCommissionAmount = commission;
  order.referralCommissionProcessedAt = now;
  if (commission <= 0) {
    order.referralCommissionSkippedReason = "no_positive_profit";
    return 0;
  }
  const previousBalance = Number(accountData.balances[referrerId] || 0);
  accountData.balances[referrerId] = previousBalance + commission;
  const entry = {
    id: "RC" + order.id,
    userId: referrerId,
    type: "referral_commission",
    amount: commission,
    orderId: order.id,
    buyerId,
    profit,
    description: `پورسانت ۵٪ از سود سفارش ${order.id}`,
    createdAt: now
  };
  accountData.ledger.push(entry);
  try { saveAccountData(); }
  catch (error) {
    accountData.balances[referrerId] = previousBalance;
    accountData.ledger.pop();
    delete order.referrerId;
    delete order.profitTotal;
    delete order.referralCommissionRate;
    delete order.referralCommissionAmount;
    delete order.referralCommissionProcessedAt;
    throw error;
  }
  return commission;
}

bot.action(/^order:(completed|rejected):([A-Za-z0-9]+)$/, async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("⛔ این گزینه فقط برای مدیر فعاله.");
  const status = ctx.match[1], id = ctx.match[2], order = orders.find(o => o.id === id);
  if (!order) return ctx.answerCbQuery("سفارش پیدا نشد.");
  if (["completed", "rejected"].includes(order.status)) return ctx.answerCbQuery("این سفارش قبلاً تعیین تکلیف شده است.");
  const now = Date.now();
  const oldStatus = order.status;
  if (status === "rejected" && order.paymentMethod === "balance" && order.paymentStatus === "paid" && !order.refundedAt) {
    const uid = String(order.userId), refund = Number(order.total || 0);
    const alreadyRefunded = accountData.ledger.some(entry => entry.type === "refund" && entry.orderId === order.id);
    if (uid && uid !== "null" && refund > 0 && !alreadyRefunded) {
      const previousBalance = Number(accountData.balances[uid] || 0);
      accountData.balances[uid] = previousBalance + refund;
      accountData.ledger.push({ id:"RF"+order.id, userId:uid, type:"refund", amount:refund, orderId:order.id, description:"عودت وجه سفارش ردشده توسط مدیریت", createdAt:now });
      try { saveAccountData(); }
      catch (saveError) { accountData.balances[uid] = previousBalance; accountData.ledger.pop(); throw saveError; }
    }
    order.paymentStatus = "refunded"; order.refundedAt = now;
  }
  order.status = status; order.updatedAt = now;
  order.statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  order.statusHistory.push({ status, at:now, previousStatus:oldStatus });
  if (status === "completed" && !order.referralCommissionProcessedAt) {
    try { applyReferralCommission(order, now); }
    catch (commissionError) {
      order.status = oldStatus;
      order.updatedAt = now;
      order.statusHistory.pop();
      console.error("Referral commission processing failed:", commissionError.message);
      return ctx.answerCbQuery("ثبت پورسانت انجام نشد؛ سفارش تکمیل نشد. دوباره تلاش کن.", { show_alert:true });
    }
  }
  saveOrders();
  let clubAwards = [];
  if (status === "completed" && order.userId) {
    try { clubAwards = awardCustomerClub(order.userId); }
    catch (clubError) { console.error("Customer club award failed:", clubError.message); }
  }
  await ctx.answerCbQuery(status === "completed" ? "🎉 سفارش تکمیل شد" : "سفارش رد شد");
  try { await ctx.editMessageReplyMarkup(orderKeyboard(id, status).reply_markup); } catch (_) {}
  const isRefunded = status === "rejected" && order.paymentStatus === "refunded";
  const clubMessage = clubAwards.length ? `\n\n🏅 جایزه باشگاه مشتریان:\n${clubAwards.map(({medal,award}) => `• ${medal.title}: ${award.rewardText || medal.rewardText}${award.rewardCode ? `\nکد تخفیف: ${award.rewardCode}` : award.rewardStatus === "pending_delivery" ? "\nوضعیت: در انتظار هماهنگی و تحویل توسط مدیریت" : ""}`).join("\n")}` : "";
  for (const {medal,award} of clubAwards) if (award.rewardStatus === "pending_delivery") {
    try { await bot.telegram.sendMessage(ADMIN_CHAT_ID, `🎁 جایزه مدال آماده تحویل است\nکاربر: ${order.userId}\nمدال: ${medal.title}\nجایزه: یک گیفت ۲۵ استارزی`); } catch (e) { console.error("Club gift admin notification failed:", e.message); }
  }
  const customerMessage = status === "completed"
    ? `🎉 خبر خوب! سفارش ${id} با موفقیت تکمیل شد.\n\nممنون که Spider man رو انتخاب کردی ❤️${clubMessage}`
    : `⚠️ سفارش ${id} امکان تکمیل نداشت.${isRefunded ? `\n\n💳 مبلغ ${Number(order.total||0).toLocaleString("fa-IR")} تومان به موجودی حسابت برگشت داده شد.` : "\n\nبرای پیگیری با پشتیبانی صحبت کن."}`;
  if (order.userId) {
    try { await bot.telegram.sendMessage(order.userId, customerMessage); }
    catch (e) { console.error("Customer order notification failed:", e.message); }
  }
  await ctx.reply(status === "completed" ? `✅ سفارش ${id} تکمیل شد.` : `❌ سفارش ${id} رد شد.${isRefunded ? " مبلغ به کیف پول مشتری برگشت." : " برای این سفارش پرداخت کیف پول ثبت نشده بود؛ عودت خودکار انجام نشد."}`);
});

const SITE_URL = "https://12mlml12.github.io/spiderman/";
const MAIN_MENU = Markup.inlineKeyboard([
  [Markup.button.callback("🟢 خرید TON", "menu:buy_ton"), Markup.button.callback("🔵 فروش TON", "menu:sell_ton")],
  [Markup.button.callback("⭐ خرید استارز", "menu:stars"), Markup.button.callback("🎁 خرید گیفت", "menu:gifts")],
  [Markup.button.callback("💎 خرید پرمیوم", "menu:premium"), Markup.button.callback("👛 ولت تلگرام", "menu:wallet")],
  [Markup.button.callback("📦 پیگیری سفارش", "menu:orders")],
  [Markup.button.callback("💳 افزایش موجودی", "menu:topup")],
  [Markup.button.callback("👤 حساب کاربری", "menu:account"), Markup.button.callback("☎️ پشتیبانی", "menu:support")]
]);

bot.action("nav:back", async (ctx) => {
  await ctx.answerCbQuery();
  const uid = String(ctx.from?.id || "");
  const stack = customerNavigationStacks.get(uid) || [];
  const previous = stack.pop();
  customerNavigationStacks.set(uid, stack);
  if (!previous?.text) return ctx.editMessageText("🕷 منوی اصلی Spider man\n\nاز بخش موردنظرت انتخاب کن:", MAIN_MENU);
  const extra = previous.reply_markup ? { reply_markup: previous.reply_markup, entities: previous.entities } : {};
  try { return await ctx.editMessageText(previous.text, extra); }
  catch (error) {
    if (/message is not modified/i.test(String(error?.description || error?.message || ""))) return;
    return ctx.editMessageText("🕷 منوی اصلی Spider man\n\nاز بخش موردنظرت انتخاب کن:", MAIN_MENU);
  }
});

const supportWaiting = new Set();
function parseBotNumber(value) {
  const normalized = String(value || "")
    .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/[٬,،\s]/g, "")
    .replace(/٫/g, ".");
  return Number(normalized);
}

function shopMessage(ctx, title, description) {
  return ctx.reply(
    `${title}\n\n${description}\n\nبرای ادامه وارد فروشگاه Spider Man شو:`,
    Markup.inlineKeyboard([[Markup.button.url("🕸 ورود به فروشگاه", SITE_URL)]])
  );
}

const awaitingPhone = new Set();
function issueAccountLoginTicket(profile) {
  const ticket = crypto.randomBytes(24).toString("hex");
  accountData.loginTickets[ticket] = { profile, expiresAt: Date.now() + 5 * 60 * 1000 };
  saveAccountData();
  return `${SITE_URL}?tg_auth=${ticket}`;
}
function accountSummaryText(userId) {
  const profile = accountData.profiles[String(userId)] || { id:String(userId) };
  const balance = Number(accountData.balances[String(userId)] || 0);
  const mine = orders.filter(o => String(o.userId) === String(userId));
  const pending = mine.filter(o => !["completed", "rejected"].includes(o.status)).length;
  const completed = mine.filter(o => o.status === "completed").length;
  const phone = String(accountData.phones[String(userId)] || "");
  const verified = Boolean(accountData.verified[String(userId)]);
  const maskedPhone = phone.length > 5 ? `${phone.slice(0,3)}••••${phone.slice(-3)}` : "ثبت شده";
  return `👤 حساب کاربری Spider man\n\nسلام ${profile.first_name || "دوست من"}! 🕷\n\n🆔 شناسه عددی: ${userId}\n📱 شماره ثبت‌شده: ${maskedPhone}\n🔐 احراز هویت: ${verified ? "تأیید شده" : "تأیید نشده"}\n💰 موجودی: ${balance.toLocaleString("fa-IR")} تومان\n📦 سفارش‌های در انتظار: ${pending.toLocaleString("fa-IR")}\n✅ سفارش‌های تکمیل‌شده: ${completed.toLocaleString("fa-IR")}\n\nهمه‌چیز مرتبه؛ از دکمه‌های پایین استفاده کن. ❤️`;
}
async function showAccountMenu(ctx) {
  const uid = String(ctx.from.id);
  if (!accountData.phones[uid]) {
    awaitingPhone.add(uid);
    return ctx.reply(
      "👋 برای ساخت حساب Spider man فقط یک قدم مونده!\n\n📱 شماره تلفنی که به همین اکانت تلگرام وصله رو با دکمه زیر بفرست تا حسابت ساخته بشه.\n\n🔒 شماره فقط با تأیید خودت دریافت می‌شه و برای اتصال امن حساب استفاده می‌شه.",
      Markup.keyboard([[Markup.button.contactRequest("📲 ثبت‌نام با شماره تلفن من")]]).resize().oneTime()
    );
  }
  const profile = accountData.profiles[uid] || publicProfile(ctx.from);
  accountData.profiles[uid] = profile;
  const loginUrl = issueAccountLoginTicket(profile);
  const verified = Boolean(accountData.verified[uid]);
  return ctx.reply(accountSummaryText(uid), Markup.inlineKeyboard([
    [Markup.button.url("🌐 ورود به حساب سایت", loginUrl)],
    [Markup.button.callback("👥 باشگاه مشتریان", "customer_club")],
    [Markup.button.callback("💳 افزایش موجودی", "wallet_topup")],
    [Markup.button.callback(verified ? "🏦 اطلاعات کارت‌به‌کارت" : "🔐 احراز هویت برای افزایش سقف", verified ? "card_info" : "customer_kyc")]
  ]));
}

bot.start(async (ctx) => {
  // Clear any persistent legacy reply keyboard before showing the current inline UI.
  await ctx.reply("🕷", Markup.removeKeyboard());
  const uid = String(ctx.from.id);
  accountData.broadcastUsers = Array.isArray(accountData.broadcastUsers) ? accountData.broadcastUsers : [];
  if (!accountData.broadcastUsers.includes(uid)) {
    accountData.broadcastUsers.push(uid);
    try { saveAccountData(); } catch (error) { console.error("Could not save broadcast recipient:", error.message); }
  }
  const payload = String(ctx.startPayload || "");
  if (payload.startsWith("ref_")) {
    const referrerId = payload.slice(4);
    if (/^\d{5,20}$/.test(referrerId) && referrerId !== uid && !accountData.referralBy[uid]) {
      accountData.referralBy[uid] = referrerId;
      accountData.referrals[referrerId] = Array.isArray(accountData.referrals[referrerId]) ? accountData.referrals[referrerId] : [];
      if (!accountData.referrals[referrerId].includes(uid)) accountData.referrals[referrerId].push(uid);
      saveAccountData();
    }
  }
  if (payload.startsWith("reg_")) {
    // Backward-compatible completion for older, unexpired website registration links.
    const challenge = payload.slice(4);
    const record = accountData.registrationChallenges[challenge];
    if (!record || record.expiresAt < Date.now()) return ctx.reply("این لینک دیگه معتبر نیست. از منوی حساب کاربری دوباره شروع کن. 🕷", MAIN_MENU);
    accountData.registrationChallenges[challenge].telegramId = String(ctx.from.id);
    saveAccountData(); awaitingPhone.add(String(ctx.from.id));
    return ctx.reply("📱 برای ساخت حساب، شماره متصل به همین تلگرام رو با دکمه زیر ارسال کن.", Markup.keyboard([[Markup.button.contactRequest("📲 ارسال شماره تلفن من")]]).resize().oneTime());
  }
  if (payload === "account") return showAccountMenu(ctx);
  return ctx.reply(
    `🕷 سلام ${ctx.from.first_name || "دوست من"}! به Spider man خوش اومدی.\n\nاینجا می‌تونی خدمات TON، استارز، گیفت و پرمیوم رو ببینی، سفارش ثبت کنی و حسابت رو مدیریت کنی. ✨\n\nاز منوی پایین انتخاب کن؛ هرجا هم نیاز به راهنمایی داشتی، پشتیبانی کنارت هست. ❤️`, MAIN_MENU
  );
});

// ---------- Admin broadcast ----------
let waitingForBroadcastText = false;
let pendingBroadcastText = null;
let pendingBroadcastMessageId = null;

bot.command("broadcast", async (ctx) => {
  if (String(ctx.from?.id) !== String(ADMIN_CHAT_ID)) return ctx.reply("⛔ این دستور فقط برای مدیر فعاله.");
  waitingForBroadcastText = true;
  pendingBroadcastText = null;
  pendingBroadcastMessageId = null;
  return ctx.reply("📢 پیام موردنظرت رو بفرست؛ متن، عکس، ویدیو یا فایل.\n\nبرای لغو، /cancel رو بزن.");
});

bot.on("message", async (ctx, next) => {
  if (!waitingForBroadcastText || String(ctx.from?.id) !== String(ADMIN_CHAT_ID)) return next();
  const message = String(ctx.message?.text || ctx.message?.caption || "پیام رسانه‌ای").trim();
  if (message.startsWith("/")) return ctx.reply("لطفاً پیام رو بفرست یا با /cancel لغو کن.");
  waitingForBroadcastText = false;
  pendingBroadcastText = message;
  pendingBroadcastMessageId = ctx.message.message_id;
  const recipients = new Set([
    ...(accountData.broadcastUsers || []),
    ...Object.keys(accountData.phones || {}),
    ...Object.keys(accountData.profiles || {}),
    ...Object.keys(accountData.balances || {})
  ]);
  return ctx.reply(
    `پیش‌نمایش پیام همگانی:\n\n${message}\n\n👥 تعداد گیرنده‌های شناسایی‌شده: ${recipients.size}\n\nارسال بشه؟`,
    Markup.inlineKeyboard([
      [Markup.button.callback("🚀 ارسال برای همه", "broadcast:send")],
      [Markup.button.callback("لغو", "broadcast:cancel")]
    ])
  );
});

bot.action("broadcast:cancel", async (ctx) => {
  if (String(ctx.from?.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  pendingBroadcastText = null;
  pendingBroadcastMessageId = null;
  await ctx.answerCbQuery("لغو شد");
  return ctx.editMessageText("ارسال پیام همگانی لغو شد.");
});

bot.action("broadcast:send", async (ctx) => {
  if (String(ctx.from?.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  if (!pendingBroadcastText) return ctx.answerCbQuery("پیامی برای ارسال وجود نداره.");
  const message = pendingBroadcastText;
  const sourceMessageId = pendingBroadcastMessageId;
  pendingBroadcastText = null;
  pendingBroadcastMessageId = null;
  const recipients = [...new Set([
    ...(accountData.broadcastUsers || []),
    ...Object.keys(accountData.phones || {}),
    ...Object.keys(accountData.profiles || {}),
    ...Object.keys(accountData.balances || {})
  ])];
  await ctx.answerCbQuery("ارسال شروع شد");
  await ctx.editMessageText(`⏳ ارسال پیام برای ${recipients.length} کاربر شروع شد...`);
  let sent = 0;
  let failed = 0;
  for (const userId of recipients) {
    try {
      await bot.telegram.copyMessage(userId, ADMIN_CHAT_ID, sourceMessageId);
      sent++;
    } catch (error) {
      failed++;
      console.error(`Broadcast failed for ${userId}:`, error.message);
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return bot.telegram.sendMessage(ADMIN_CHAT_ID,
    `✅ ارسال همگانی تموم شد.\n\n📨 ارسال موفق: ${sent}\n⚠️ ارسال ناموفق: ${failed}\n👥 کل گیرنده‌ها: ${recipients.length}`
  );
});

bot.action("customer_club", async ctx => {
  await ctx.answerCbQuery();
  return ctx.reply("👥 باشگاه مشتریان Spider man\n\nاز گزینه‌های زیر استفاده کن:", Markup.inlineKeyboard([
    [Markup.button.callback("📊 آمار زیرمجموعه‌ها", "referrals:stats")],
    [Markup.button.callback("🔗 ساخت لینک اختصاصی", "referrals:link")]
  ]));
});
bot.action("referrals:stats", async ctx => {
  await ctx.answerCbQuery();
  const uid = String(ctx.from.id);
  const ids = Array.isArray(accountData.referrals[uid]) ? accountData.referrals[uid] : [];
  const registered = ids.filter(id => Boolean(accountData.phones[String(id)])).length;
  const earned = accountData.ledger.filter(entry => entry.type === "referral_commission" && String(entry.userId) === uid)
    .reduce((sum, entry) => sum + Math.max(0, Number(entry.amount || 0)), 0);
  return ctx.reply(`📊 آمار زیرمجموعه‌های شما\n\n👥 کل افرادی که با لینک شما وارد بات شده‌اند: ${ids.length.toLocaleString("fa-IR")}\n✅ ثبت‌نام‌کرده‌ها: ${registered.toLocaleString("fa-IR")}\n💰 مجموع پورسانت دریافت‌شده: ${earned.toLocaleString("fa-IR")} تومان\n\nپورسانت برابر ۵٪ سود واقعی سفارش‌های تکمیل‌شده زیرمجموعه‌هاست؛ سفارش‌های TON مشمول پورسانت نیستند.`, Markup.inlineKeyboard([[Markup.button.callback("🔗 ساخت لینک اختصاصی", "referrals:link")]]));
});
bot.action("referrals:link", async ctx => {
  await ctx.answerCbQuery();
  const uid = String(ctx.from.id);
  const link = `https://t.me/spider_mana_bot?start=ref_${uid}`;
  return ctx.reply(`🔗 لینک اختصاصی دعوت شما:\n${link}\n\nاین لینک را برای دوستانت بفرست تا با ورود به بات در آمار زیرمجموعه‌های تو ثبت شوند.`, Markup.inlineKeyboard([[Markup.button.callback("📊 آمار زیرمجموعه‌ها", "referrals:stats")]]));
});

bot.action("menu:account", async (ctx) => { try { await ctx.answerCbQuery(); } catch (_) {} return showAccountMenu(ctx); });
bot.action("menu:home", async (ctx) => { try { await ctx.answerCbQuery(); } catch (_) {} customerNavigationStacks.set(String(ctx.from?.id || ""), []); return ctx.reply("🕸 برگشتیم به منوی اصلی؛ از کجا شروع کنیم؟", MAIN_MENU); });
function iranDayStart(timestamp = Date.now()) {
  const iranOffset = 3.5 * 60 * 60 * 1000;
  const shifted = new Date(timestamp + iranOffset);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - iranOffset;
}
function cardTopupDailyLimit(uid) {
  return accountData.verified[String(uid)] ? 4000000 : 520000;
}
function cardTopupUsedToday(uid) {
  const start = iranDayStart();
  return accountData.topups
    .filter(x => String(x.userId) === String(uid) && x.method === "card" && x.createdAt >= start && x.status !== "rejected")
    .reduce((sum, x) => sum + Number(x.amountToman || 0), 0);
}
function cardPaymentDetailsText(uid) {
  const verified = Boolean(accountData.verified[String(uid)]);
  const limit = cardTopupDailyLimit(uid);
  return `🏦 اطلاعات کارت‌به‌کارت Spider man\n\nبانک: ایران‌زمین\nشماره کارت: \u200E5057 8519 4097 3560\u200E\nبه نام: ماهان معینی‌فرد\n\n📌 سقف روزانه کارت‌به‌کارت حساب شما: ${limit.toLocaleString("fa-IR")} تومان\n${verified ? "✅ احراز هویت تأیید شده؛ سقف افزایش‌یافته برای حساب شما فعاله." : "🔐 برای افزایش سقف کارت‌به‌کارت، احراز هویت حساب کاربری لازمه."}\n\n⚠️ فقط به همین شماره کارت واریز کن. قبل از پرداخت، نام صاحب کارت رو بررسی کن. بعد از واریز، تصویر واضح رسید رو همین‌جا ارسال کن. شارژ موجودی فقط پس از بررسی و تأیید مدیریت انجام می‌شه.`;
}

const topupFlows = new Map();
function topupMethodKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("💳 کارت‌به‌کارت", "wallet_card")],
    [Markup.button.callback("◈ شارژ با TON", "wallet_ton")],
    [Markup.button.callback("🔐 احراز هویت / افزایش سقف", "customer_kyc")]
  ]);
}
bot.action("menu:topup", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  const uid = String(ctx.from.id);
  if (!accountData.phones[uid]) {
    awaitingPhone.add(uid);
    return ctx.reply("📱 برای افزایش موجودی، اول باید حساب کاربری‌ات رو با شماره متصل به همین تلگرام ثبت‌نام کنی.\n\nدکمه زیر رو بزن تا ثبت‌نام انجام بشه.", Markup.keyboard([[Markup.button.contactRequest("📲 ثبت‌نام با شماره تلفن من")]]).resize().oneTime());
  }
  const remaining = Math.max(0, cardTopupDailyLimit(uid) - cardTopupUsedToday(uid));
  return ctx.reply(`💳 افزایش موجودی کیف پول Spider man\n\n💰 موجودی فعلی: ${Number(accountData.balances[uid] || 0).toLocaleString("fa-IR")} تومان\n📅 سقف روزانه کارت‌به‌کارت: ${cardTopupDailyLimit(uid).toLocaleString("fa-IR")} تومان\n📌 باقی‌مانده امروز: ${remaining.toLocaleString("fa-IR")} تومان\n\n🚨 هشدار امنیتی: فقط به اطلاعاتی اعتماد کن که همین ربات رسمی نمایش می‌ده. هیچ‌وقت رمز پویا، CVV2، کد پیامکی یا کد ورود تلگرام رو برای هیچ‌کس نفرست. مراقب صفحات و پیام‌های جعلی باش!\n\nروش افزایش موجودی رو انتخاب کن:`, topupMethodKeyboard());
});
bot.action("wallet_topup", async (ctx) => {
  await ctx.answerCbQuery();
  return ctx.reply("💳 روش افزایش موجودی رو انتخاب کن:", topupMethodKeyboard());
});
bot.action("wallet_card", async (ctx) => {
  const uid = String(ctx.from.id);
  shopFlows.delete(uid);
  await ctx.answerCbQuery();
  if (!accountData.phones[uid]) return ctx.reply("اول از منوی حساب کاربری ثبت‌نام کن.", MAIN_MENU);
  const remaining = Math.max(0, cardTopupDailyLimit(uid) - cardTopupUsedToday(uid));
  if (remaining <= 0) return ctx.reply(`⛔ سقف روزانه کارت‌به‌کارت شما تکمیل شده است.\n\n🔐 برای افزایش سقف روزانه تا ۴٬۰۰۰٬۰۰۰ تومان، احراز هویت حساب کاربری لازمه.`, Markup.inlineKeyboard([[Markup.button.callback("🔐 درخواست احراز هویت", "customer_kyc")]]));
  topupFlows.set(uid, { method:"card", stage:"amount", remaining });
  return ctx.reply(`${cardPaymentDetailsText(uid)}\n\n✍️ حالا مبلغی که واریز کردی رو به تومان و فقط به‌صورت عدد بفرست.\nحداکثر مبلغ قابل ثبت امروز: ${remaining.toLocaleString("fa-IR")} تومان\nبرای لغو /cancel رو بزن.`);
});
bot.action("wallet_ton", async (ctx) => {
  const uid = String(ctx.from.id);
  shopFlows.delete(uid);
  await ctx.answerCbQuery();
  if (!accountData.phones[uid]) return ctx.reply("اول از منوی حساب کاربری ثبت‌نام کن.", MAIN_MENU);
  topupFlows.set(uid, { method:"ton", stage:"amount" });
  return ctx.reply("◈ افزایش موجودی با TON\n\nمقدار TON موردنظرت رو وارد کن (مثلاً 2.5). بعد دکمه انتقال خودکار با Tonkeeper نمایش داده می‌شه و پس از برگشت، شناسه تراکنش رو می‌گیریم.\n⚠️ موجودی فقط بعد از بررسی و تأیید مدیریت افزایش پیدا می‌کنه.\nبرای لغو /cancel رو بزن.");
});

bot.action("wallet_ton:transferred", async (ctx) => {
  const uid = String(ctx.from.id), flow = topupFlows.get(uid);
  if (!flow || flow.method !== "ton" || flow.stage !== "transfer") return ctx.answerCbQuery("درخواست شارژ فعالی پیدا نشد.", { show_alert:true });
  await ctx.answerCbQuery();
  flow.stage = "tx_hash"; topupFlows.set(uid, flow);
  return ctx.reply("🔎 شناسه تراکنش (TX Hash) انتقالت رو بفرست تا همراه مقدار، زمان و اطلاعات حسابت برای مدیریت ارسال بشه. فقط شناسه تراکنش رو بفرست؛ عبارت بازیابی یا کدهای امنیتی لازم نیست.");
});

async function createBotTopup(ctx, method, amountToman, amountLabel, note, receiptBuffer = null, receiptFileId = null) {
  const profile = publicProfile(ctx.from);
  if (method === "card") {
    const remaining = Math.max(0, cardTopupDailyLimit(profile.id) - cardTopupUsedToday(profile.id));
    if (amountToman > remaining) throw new Error(`سقف باقی‌مانده امروز ${remaining.toLocaleString("fa-IR")} تومان است.`);
  }
  const id = "TP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
  const topup = { id, userId:String(profile.id), profile, method, amountToman, amountLabel, note,
    status:"pending", createdAt:Date.now(), adminNotifiedAt:null, adminNotifyError:null,
    receiptMime:receiptBuffer ? "jpeg" : null, receiptBase64:receiptBuffer ? receiptBuffer.toString("base64") : null, receiptFileId };
  accountData.topups.push(topup);
  saveAccountData();
  const notified = await sendTopupNotification(topup, receiptBuffer, receiptFileId);
  return { id, notified };
}

bot.on("photo", async (ctx, next) => {
  const uid = String(ctx.from.id), flow = topupFlows.get(uid);
  if (!flow || flow.method !== "card" || flow.stage !== "receipt") return next();
  try {
    const photos = ctx.message.photo || [];
    const photo = photos[photos.length - 1];
    if (!photo) return ctx.reply("⚠️ تصویر رسید دریافت نشد؛ دوباره به‌صورت عکس ارسال کن.");
    const remaining = Math.max(0, cardTopupDailyLimit(uid) - cardTopupUsedToday(uid));
    if (flow.amountToman > remaining) {
      topupFlows.delete(uid);
      return ctx.reply(`⛔ سقف باقی‌مانده امروزت ${remaining.toLocaleString("fa-IR")} تومان شده. درخواست ثبت نشد.`, MAIN_MENU);
    }
    const result = await createBotTopup(ctx, "card", flow.amountToman, flow.amountToman.toLocaleString("fa-IR") + " تومان", "ثبت درخواست از ربات", null, photo.file_id);
    topupFlows.delete(uid);
    return ctx.reply(`✅ درخواست افزایش موجودی ثبت شد.\n\n🧾 کد پیگیری: ${result.id}\n💰 مبلغ: ${flow.amountToman.toLocaleString("fa-IR")} تومان\n⏳ وضعیت: در انتظار بررسی مدیریت\n\nبعد از تأیید رسید، مبلغ به کیف پولت اضافه می‌شه.`, MAIN_MENU);
  } catch (error) {
    console.error("Bot card receipt processing failed:", error.message);
    return ctx.reply("⚠️ دریافت رسید با مشکل مواجه شد. دوباره عکس رو ارسال کن یا /cancel رو بزن.");
  }
});

bot.action("customer_kyc", async (ctx) => {
  const uid = String(ctx.from.id);
  if (!accountData.phones[uid]) return ctx.answerCbQuery("اول باید حساب کاربری‌ات رو با شماره ثبت کنی.", { show_alert:true });
  if (accountData.verified[uid]) return ctx.answerCbQuery("احراز هویتت قبلاً تأیید شده است.", { show_alert:true });
  await ctx.answerCbQuery();
  accountData.kycRequests[uid] = { requestedAt: Date.now(), profile: publicProfile(ctx.from) };
  saveAccountData();
  try {
    await bot.telegram.sendMessage(ADMIN_CHAT_ID,
      `🔐 درخواست احراز هویت مشتری\n👤 ${ctx.from.first_name || ""} ${ctx.from.last_name || ""}\n🆔 آیدی عددی: ${uid}\n🔗 نام کاربری: ${ctx.from.username ? "@" + ctx.from.username : "ندارد"}\n\nبرای تأیید از دستور زیر استفاده کن:\n/verify ${uid}`);
  } catch (error) {
    console.error("KYC admin notification failed:", error.message);
    return ctx.reply("ارسال درخواست به مدیریت ناموفق بود. کمی بعد دوباره تلاش کن.");
  }
  return ctx.reply(
    "🔐 درخواست احراز هویتت برای مدیریت ثبت شد.\n\nبرای ادامه بررسی، از دکمه زیر به پشتیبانی پیام بده و اطلاعات موردنیاز احراز هویت رو ارائه کن. بعد از بررسی، تأیید نهایی در همین ربات ثبت می‌شه.",
    Markup.inlineKeyboard([[Markup.button.url("💬 گفتگو با پشتیبانی", "https://t.me/izorr")]])
  );
});

bot.action("card_info", async (ctx) => {
  const uid = String(ctx.from.id);
  if (!accountData.verified[uid]) return ctx.answerCbQuery("ابتدا باید احراز هویتت تأیید شود.", { show_alert:true });
  await ctx.answerCbQuery();
  return ctx.reply(cardPaymentDetailsText(uid));
});

bot.on("contact", async (ctx) => {
  const contact = ctx.message.contact;
  const uid = String(ctx.from.id);
  if (!contact || String(contact.user_id) !== uid) {
    return ctx.reply("⚠️ فقط شماره متصل به همین حساب تلگرام پذیرفته می‌شه. لطفاً دکمه «ارسال شماره تلفن من» رو بزن.");
  }
  const legacyChallenge = Object.entries(accountData.registrationChallenges)
    .find(([, value]) => value.telegramId === uid && value.expiresAt > Date.now());
  if (!awaitingPhone.has(uid) && !legacyChallenge && accountData.phones[uid]) {
    return ctx.reply("✅ حساب تو قبلاً ساخته شده. برای دیدن اطلاعات، «👤 حساب کاربری» رو بزن.", MAIN_MENU);
  }
  if (!awaitingPhone.has(uid) && !legacyChallenge) {
    return ctx.reply("برای ثبت شماره، اول از منوی «👤 حساب کاربری» شروع کن.", MAIN_MENU);
  }
  awaitingPhone.delete(uid);
  if (legacyChallenge) delete accountData.registrationChallenges[legacyChallenge[0]];
  const profile = publicProfile(ctx.from);
  accountData.phones[uid] = String(contact.phone_number || "");
  accountData.profiles[uid] = profile;
  const loginUrl = issueAccountLoginTicket(profile);
  saveAccountData();
  await ctx.reply("✅ شماره دریافت شد؛ دکمه ثبت‌نام حذف شد.", Markup.removeKeyboard());
  await ctx.reply(
    `🎉 حسابت با موفقیت ساخته شد!\n\n${accountSummaryText(uid)}\n\nحالا می‌تونی با خیال راحت وارد سایت بشی. 🕷`,
    Markup.inlineKeyboard([
      [Markup.button.url("🌐 ورود به حساب سایت", loginUrl)],
      [Markup.button.callback("🔐 احراز هویت مشتری", "customer_kyc")]
    ])
  );
  // The account confirmation is the only message for registration; the next navigation is inline.
});


// ---------- Discount / coupon management ----------
const adminDiscountFlows = new Map();
function isAdmin(ctx) { return String(ctx.from?.id) === String(ADMIN_CHAT_ID); }
function discountPanelText() {
  const coupons = Object.values(accountData.coupons || {});
  const active = coupons.filter(c => c.active);
  const rows = active.slice(0, 15).map(c => `• ${c.code}: ${Number(c.amount).toLocaleString("fa-IR")} تومان | ${c.used || 0}${c.maxUses ? `/${c.maxUses}` : ""} استفاده`).join("\n");
  return `🎟 پنل مدیریت تخفیف Spider man\n\nکدهای فعال: ${active.length}\n${rows || "فعلاً کدی ساخته نشده."}\n\nاز دکمه‌های زیر استفاده کن:`;
}
function discountPanelKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("➕ ساخت کد تخفیف", "discount:create")],
    [Markup.button.callback("📋 مشاهده کدها", "discount:list"), Markup.button.callback("🗑 حذف کد", "discount:delete")],
    [Markup.button.callback("🔄 بروزرسانی پنل", "discount:refresh")]
  ]);
}
bot.command("discounts", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("⛔ این پنل فقط برای مدیر فعاله.");
  return ctx.reply(discountPanelText(), discountPanelKeyboard());
});
bot.action(/^discount:(refresh|list)$/, async ctx => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  await ctx.answerCbQuery();
  return ctx.editMessageText(discountPanelText(), discountPanelKeyboard()).catch(() => ctx.reply(discountPanelText(), discountPanelKeyboard()));
});
bot.action("discount:create", async ctx => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  await ctx.answerCbQuery();
  adminDiscountFlows.set(String(ctx.from.id), {stage:"code"});
  return ctx.reply("✍️ کد تخفیف دلخواه رو بفرست.\nمثلاً: SPIDER20\n\nبرای لغو /cancel رو بزن.");
});
bot.action("discount:delete", async ctx => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  await ctx.answerCbQuery();
  adminDiscountFlows.set(String(ctx.from.id), {stage:"delete"});
  return ctx.reply("کدی که می‌خوای غیرفعال بشه رو بفرست:");
});
bot.on("text", async (ctx, next) => {
  const uid = String(ctx.from.id), state = adminDiscountFlows.get(uid);
  if (!state || !isAdmin(ctx)) return next();
  const value = String(ctx.message.text || "").trim();
  if (value === "/cancel") { adminDiscountFlows.delete(uid); return ctx.reply("فرایند لغو شد.", discountPanelKeyboard()); }
  if (state.stage === "code") {
    const code = value.toUpperCase();
    if (!/^[A-Z0-9_-]{3,24}$/.test(code)) return ctx.reply("⚠️ کد باید ۳ تا ۲۴ کاراکتر و فقط شامل حروف انگلیسی، عدد، خط تیره یا زیرخط باشه.");
    if (accountData.coupons[code]?.active) return ctx.reply("این کد از قبل فعاله. یه کد دیگه بفرست.");
    state.code = code; state.stage = "amount";
    return ctx.reply("💰 مبلغ تخفیف رو به تومان وارد کن؛ مثلاً 25000");
  }
  if (state.stage === "amount") {
    const amount = Number(value.replace(/[,\s٬]/g, ""));
    if (!Number.isSafeInteger(amount) || amount < 1000 || amount > 100000000) return ctx.reply("⚠️ مبلغ معتبر نیست. عددی بین ۱٬۰۰۰ تا ۱۰۰٬۰۰۰٬۰۰۰ تومان وارد کن.");
    state.amount = amount; state.stage = "limit";
    return ctx.reply("🔢 حداکثر تعداد استفاده از این کد رو وارد کن.\nبرای نامحدود بنویس 0.");
  }
  if (state.stage === "limit") {
    const maxUses = Number(value);
    if (!Number.isSafeInteger(maxUses) || maxUses < 0 || maxUses > 1000000) return ctx.reply("⚠️ تعداد معتبر نیست؛ عدد صفر یا بیشتر وارد کن.");
    accountData.coupons[state.code] = {code:state.code, amount:state.amount, maxUses, used:0, active:true, createdAt:Date.now(), createdBy:uid};
    try { saveAccountData(); } catch (e) { delete accountData.coupons[state.code]; adminDiscountFlows.delete(uid); return ctx.reply("⚠️ ذخیره کد انجام نشد. دوباره تلاش کن."); }
    adminDiscountFlows.delete(uid);
    return ctx.reply(`✅ کد تخفیف ساخته شد!\n\n🎟 کد: ${state.code}\n💸 مبلغ: ${state.amount.toLocaleString("fa-IR")} تومان\n🔢 سقف استفاده: ${maxUses ? maxUses.toLocaleString("fa-IR") : "نامحدود"}`, discountPanelKeyboard());
  }
  if (state.stage === "delete") {
    const code = value.toUpperCase(), coupon = accountData.coupons[code];
    if (!coupon || !coupon.active) return ctx.reply("این کد فعال پیدا نشد. دوباره کد رو بفرست یا /cancel بزن.");
    coupon.active = false;
    try { saveAccountData(); } catch (e) { coupon.active = true; adminDiscountFlows.delete(uid); return ctx.reply("⚠️ ذخیره تغییرات انجام نشد."); }
    adminDiscountFlows.delete(uid);
    return ctx.reply(`🗑 کد ${code} غیرفعال شد.`, discountPanelKeyboard());
  }
  return next();
});

bot.command("verify", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.reply("⛔ این دستور فقط برای مدیر فعاله.");
  const uid = String(ctx.message.text || "").trim().split(/\s+/)[1] || "";
  if (!/^\d{5,20}$/.test(uid)) return ctx.reply("فرمت دستور صحیح نیست.\nنمونه: /verify 123456789");
  if (!accountData.phones[uid]) return ctx.reply("⚠️ این آیدی هنوز با شماره تلفن در ربات ثبت‌نام نکرده است.");
  if (accountData.verified[uid]) return ctx.reply("✅ این مشتری قبلاً احراز هویت شده است.");
  accountData.verified[uid] = { verifiedAt: Date.now(), verifiedBy: String(ctx.from.id) };
  delete accountData.kycRequests[uid];
  saveAccountData();
  try {
    await bot.telegram.sendMessage(uid, "✅ احراز هویت حساب Spider man شما تأیید شد.\n\n🔓 سقف روزانه کارت‌به‌کارت شما به ۴٬۰۰۰٬۰۰۰ تومان افزایش پیدا کرد. برای شارژ از گزینه «💳 افزایش موجودی» در منوی ربات استفاده کن.", Markup.inlineKeyboard([[Markup.button.callback("💳 افزایش موجودی", "wallet_topup")]]));
  } catch (error) {
    console.error("KYC approval notification failed:", error.message);
  }
  return ctx.reply(`✅ احراز هویت مشتری با موفقیت تأیید شد.\nآیدی عددی: ${uid}`);
});

bot.command("addbalance", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.reply("⛔ این دستور فقط برای مدیر فعاله.");
  const parts = String(ctx.message.text || "").trim().split(/\s+/);
  const uid = String(parts[1] || "").trim();
  const amount = Number(String(parts[2] || "").replace(/,/g, ""));
  if (!/^\d{5,20}$/.test(uid) || !Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000000) {
    return ctx.reply("🧾 فرمت دستور درست نیست.\n\nمثال:\n/addbalance 123456789 500000\n\nمبلغ به تومان وارد می‌شه.");
  }
  if (!accountData.phones[uid]) return ctx.reply("⚠️ برای این شناسه حساب ثبت‌شده‌ای پیدا نکردم. مطمئن شو کاربر قبلاً با شماره در ربات ثبت‌نام کرده.");
  const previous = Number(accountData.balances[uid] || 0);
  const next = previous + amount;
  if (!Number.isSafeInteger(next)) return ctx.reply("مبلغ نهایی از محدوده مجاز بیشتره.");
  accountData.balances[uid] = next;
  const ledgerEntry = { id:"AD"+Date.now().toString(36).toUpperCase()+crypto.randomBytes(2).toString("hex").toUpperCase(), userId:uid, type:"admin_adjustment", amount, description:"افزایش موجودی توسط مدیر", createdAt:Date.now() };
  accountData.ledger.push(ledgerEntry);
  try { saveAccountData(); }
  catch (saveError) { accountData.balances[uid] = previous; accountData.ledger.pop(); return ctx.reply("⚠️ ذخیره افزایش موجودی انجام نشد؛ موجودی تغییر نکرد. دوباره تلاش کن."); }
  await ctx.reply(`✅ موجودی کاربر با موفقیت افزایش پیدا کرد.\n\n🆔 شناسه: ${uid}\n➕ مبلغ افزایش: ${amount.toLocaleString("fa-IR")} تومان\n💰 موجودی قبلی: ${previous.toLocaleString("fa-IR")} تومان\n💳 موجودی جدید: ${next.toLocaleString("fa-IR")} تومان`);
  try { await bot.telegram.sendMessage(uid, `🎁 موجودی حسابت توسط مدیریت Spider man افزایش پیدا کرد!\n\n➕ مبلغ شارژ: ${amount.toLocaleString("fa-IR")} تومان\n💰 موجودی جدید: ${next.toLocaleString("fa-IR")} تومان\n\nممنون که همراه مایی ❤️`); }
  catch (error) { console.warn("Manual balance notification failed:", error.message); }
});

bot.command("deductbalance", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.reply("⛔ این دستور فقط برای مدیر فعاله.");
  const parts = String(ctx.message.text || "").trim().split(/\s+/);
  const uid = String(parts[1] || "");
  const amount = parseBotNumber(parts[2] || "");
  if (!/^\d{5,20}$/.test(uid) || !Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000000) {
    return ctx.reply("فرمت دستور درست نیست.\nنمونه: /deductbalance 123456789 250000\nمبلغ به تومان است.");
  }
  const previous = Number(accountData.balances[uid] || 0);
  if (previous < amount) return ctx.reply(`⛔ موجودی کاربر کافی نیست.\nموجودی فعلی: ${previous.toLocaleString("fa-IR")} تومان`);
  const next = previous - amount;
  accountData.balances[uid] = next;
  accountData.ledger.push({id:"AD"+Date.now().toString(36).toUpperCase()+crypto.randomBytes(2).toString("hex").toUpperCase(),userId:uid,type:"admin_adjustment",amount:-amount,description:"کسر موجودی توسط مدیر",createdAt:Date.now()});
  try { saveAccountData(); }
  catch (error) { accountData.balances[uid] = previous; accountData.ledger.pop(); return ctx.reply("⚠️ ذخیره انجام نشد؛ موجودی تغییر نکرد."); }
  await ctx.reply(`✅ موجودی کم شد.\n🆔 آیدی: ${uid}\n➖ کسر: ${amount.toLocaleString("fa-IR")} تومان\n💰 موجودی قبلی: ${previous.toLocaleString("fa-IR")} تومان\n💳 موجودی جدید: ${next.toLocaleString("fa-IR")} تومان`);
  try { await bot.telegram.sendMessage(uid, `ℹ️ مبلغ ${amount.toLocaleString("fa-IR")} تومان توسط مدیریت از موجودی حساب شما کسر شد.\nموجودی جدید: ${next.toLocaleString("fa-IR")} تومان`); } catch (_) {}
});

bot.command("zerobalance", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.reply("⛔ این دستور فقط برای مدیر فعاله.");
  const uid = String(ctx.message.text || "").trim().split(/\s+/)[1] || "";
  if (!/^\d{5,20}$/.test(uid)) return ctx.reply("فرمت دستور درست نیست.\nنمونه: /zerobalance 123456789");
  const previous = Number(accountData.balances[uid] || 0);
  accountData.balances[uid] = 0;
  accountData.ledger.push({id:"AD"+Date.now().toString(36).toUpperCase()+crypto.randomBytes(2).toString("hex").toUpperCase(),userId:uid,type:"admin_adjustment",amount:-previous,description:"صفر کردن موجودی توسط مدیر",createdAt:Date.now()});
  try { saveAccountData(); }
  catch (error) { accountData.balances[uid] = previous; accountData.ledger.pop(); return ctx.reply("⚠️ ذخیره انجام نشد؛ موجودی تغییر نکرد."); }
  await ctx.reply(`✅ موجودی کاربر صفر شد.\n🆔 آیدی: ${uid}\n💰 موجودی قبلی: ${previous.toLocaleString("fa-IR")} تومان\n💳 موجودی جدید: ۰ تومان`);
  try { await bot.telegram.sendMessage(uid, "ℹ️ موجودی حساب شما توسط مدیریت به صفر تغییر داده شد."); } catch (_) {}
});

bot.command("complete", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.reply("⛔ این دستور فقط برای مدیر فعاله.");
  const id = String(ctx.message.text || "").trim().split(/\s+/)[1] || "";
  const order = orders.find(item => item.id === id);
  if (!order) return ctx.reply("🔎 سفارشی با این کد پیدا نکردم. شناسه رو دوباره بررسی کن.");
  if (["completed", "rejected"].includes(order.status)) return ctx.reply("این سفارش قبلاً تعیین تکلیف شده.");
  order.status = "completed"; order.updatedAt = Date.now();
  order.statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  order.statusHistory.push({ status:"completed", at:Date.now() });
  saveOrders();
  let clubAwards = [];
  if (order.userId) { try { clubAwards = awardCustomerClub(order.userId); } catch (clubError) { console.error("Customer club award failed:", clubError.message); } }
  if (order.userId) {
    const clubMessage = clubAwards.length ? `\n\n🏅 جایزه باشگاه مشتریان:\n${clubAwards.map(({medal,award}) => `• ${medal.title}: ${award.rewardText || medal.rewardText}${award.rewardCode ? `\nکد تخفیف: ${award.rewardCode}` : award.rewardStatus === "pending_delivery" ? "\nوضعیت: در انتظار تحویل توسط مدیریت" : ""}`).join("\n")}` : "";
    for (const {medal,award} of clubAwards) if (award.rewardStatus === "pending_delivery") {
      try { await bot.telegram.sendMessage(ADMIN_CHAT_ID, `🎁 جایزه مدال آماده تحویل است\nکاربر: ${order.userId}\nمدال: ${medal.title}\nجایزه: یک گیفت ۲۵ استارزی`); } catch (e) { console.error("Club gift admin notification failed:", e.message); }
    }
    try { await bot.telegram.sendMessage(order.userId, `🎉 خبر خوب! سفارش ${id} با موفقیت تکمیل شد.\n\nممنون که Spider man رو انتخاب کردی ❤️${clubMessage}`); }
    catch (error) { console.warn("Complete command notification failed:", error.message); }
  }
  return ctx.reply(`✅ سفارش ${id} تکمیل شد.`);
});

// Mark a manually delivered 25-Star club gift as fulfilled.
bot.command("clubgift_done", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.reply("⛔ این دستور فقط برای مدیر فعاله.");
  const uid = String(ctx.message.text || "").trim().split(/\s+/)[1] || "";
  const award = accountData.customerClubAwards?.[uid]?.gift_collector;
  if (!/^\d{5,20}$/.test(uid) || !award) return ctx.reply("برای این کاربر جایزه کلکسیونر گیفت ثبت نشده است.\nنمونه: /clubgift_done 123456789");
  if (award.rewardStatus === "delivered") return ctx.reply("این جایزه قبلاً تحویل‌شده ثبت شده است.");
  if (award.rewardStatus !== "pending_delivery") return ctx.reply("این جایزه در وضعیت انتظار تحویل نیست.");
  award.rewardStatus = "delivered";
  award.deliveredAt = Date.now();
  try { saveAccountData(); }
  catch (error) { award.rewardStatus = "pending_delivery"; delete award.deliveredAt; return ctx.reply("⚠️ ذخیره وضعیت تحویل انجام نشد."); }
  try { await bot.telegram.sendMessage(uid, "🎁 جایزه مدال کلکسیونر گیفت با موفقیت تحویل شد. ممنون از همراهی‌ات با Spider man!"); } catch (error) { console.warn("Club gift delivery notification failed:", error.message); }
  return ctx.reply(`✅ تحویل جایزه گیفت ۲۵ استارزی برای کاربر ${uid} ثبت شد.`);
});

bot.command("pendingtopups", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) {
    return ctx.reply("⛔ دسترسی غیرمجاز.");
  }
  const pending = accountData.topups
    .filter(item => item.status === "pending")
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, 30);
  if (!pending.length) return ctx.reply("✅ درخواست افزایش موجودیِ در انتظار بررسی وجود ندارد.");
  await ctx.reply(`📋 ${pending.length} درخواست در انتظار بررسی پیدا شد. موارد زیر ارسال می‌شوند:`);
  for (const item of pending) {
    try {
      const recoveryMessage = `🔁 بازیابی درخواست افزایش موجودی\n🧾 کد: ${item.id}\n👤 ${item.profile?.first_name || ""} ${item.profile?.last_name || ""}\n🆔 ${item.profile?.username ? "@" + item.profile.username : item.userId}\nروش: ${item.method === "card" ? "کارت‌به‌کارت" : "TON"}\nمبلغ: ${item.amountLabel}\nمعادل شارژ: ${Number(item.amountToman || 0).toLocaleString("fa-IR")} تومان\n${item.note ? "توضیحات: " + item.note : ""}`;
      if (item.receiptFileId || item.receiptBase64) {
        const ext = item.receiptMime === "png" ? "png" : item.receiptMime === "webp" ? "webp" : "jpg";
        await bot.telegram.sendPhoto(
          ADMIN_CHAT_ID,
          item.receiptFileId || { source: Buffer.from(item.receiptBase64, "base64"), filename: `receipt-${item.id}.${ext}` },
          { caption: recoveryMessage, ...adminDecisionKeyboard("topup", item.id) }
        );
      } else {
        await bot.telegram.sendMessage(ADMIN_CHAT_ID, recoveryMessage, adminDecisionKeyboard("topup", item.id));
      }
    } catch (error) {
      console.error("Pending top-up recovery failed:", item.id, error.message);
    }
  }
});

bot.command("menu", (ctx) => ctx.reply("🕸 منوی اصلی Spider Man", MAIN_MENU));
bot.command("help", (ctx) => ctx.reply(
  "🕷 راهنمای کوچولوی Spider man\n\n🛒 برای خرید یا فروش، گزینه موردنظرت رو انتخاب کن.\n👤 برای دیدن موجودی و ورود به سایت، «حساب کاربری» رو بزن.\n📦 برای پیگیری سفارش‌هات از «پیگیری سفارش» استفاده کن.\n☎️ هرجا به کمک نیاز داشتی، پشتیبانی کنارت هست. ❤️\n\n🔐 دستورات مدیر: /deductbalance ID AMOUNT و /zerobalance ID",
  MAIN_MENU
));

const shopFlows = new Map();
const SHOP_GIFTS = [
  { key:"teddy", title:"گیفت تدی", emoji:"🧸", stars:15, price:73000 },
  { key:"christmas_teddy", title:"تدی کریسمس", emoji:"🎅", stars:50, price:255000, featured:true },
  { key:"heart", title:"گیفت قلب", emoji:"❤️", stars:15, price:73000 },
  { key:"rose", title:"گیفت رز", emoji:"🌹", stars:25, price:130000 },
  { key:"giftbox", title:"گیفت جعبه هدیه", emoji:"🎁", stars:25, price:130000 },
  { key:"cake", title:"گیفت کیک", emoji:"🎂", stars:50, price:255000 },
  { key:"rocket", title:"گیفت موشک", emoji:"🚀", stars:50, price:255000 },
  { key:"wine", title:"گیفت شراب", emoji:"🍷", stars:50, price:255000 },
  { key:"bouquet", title:"گیفت دسته گل", emoji:"💐", stars:50, price:255000 },
  { key:"diamond", title:"گیفت الماس", emoji:"💎", stars:100, price:485000 },
  { key:"ring", title:"گیفت انگشتر", emoji:"💍", stars:100, price:485000 },
  { key:"trophy", title:"گیفت جام", emoji:"🏆", stars:1000, price:null }
];
function startShopFlow(ctx, kind, stage, data = {}) {
  const uid = String(ctx.from.id);
  topupFlows.delete(uid);
  supportWaiting.delete(ctx.from.id);
  shopFlows.set(uid, { kind, stage, data, startedAt:Date.now() });
}
const TON_SELL_WALLET = "UQDQG-rUGwVznDM4vQkOiyO-wd5pHC6lQtQK8cOGhckQgdRe";
function tonToNano(value) {
  const fixed = Number(value).toFixed(9);
  const [whole, fraction = ""] = fixed.split(".");
  return (BigInt(whole) * 1000000000n + BigInt((fraction + "000000000").slice(0, 9))).toString();
}
function tonkeeperTransferUrl(amountTon) {
  const params = new URLSearchParams({ amount: tonToNano(amountTon), text: "Spider man TON sale" });
  return `https://app.tonkeeper.com/transfer/${TON_SELL_WALLET}?${params.toString()}`;
}
function tonSellTransferKeyboard(amountTon) {
  return Markup.inlineKeyboard([
    [Markup.button.url("◈ انتقال خودکار با Tonkeeper", tonkeeperTransferUrl(amountTon))],
    [Markup.button.callback("✅ انتقال دادم", "ton_sell:transferred")],
    [Markup.button.callback("❌ لغو درخواست", "shop:cancel")]
  ]);
}
function shopConfirmKeyboard() {
  return Markup.inlineKeyboard([[Markup.button.callback("✅ ثبت سفارش", "shop:confirm"), Markup.button.callback("لغو", "shop:cancel")]]);
}
function starsPriceBreakdown(amount, rate) {
  const marketPerStar = rate.rateToman * (0.015 / rate.tonUsd);
  const marketTotal = Math.round(amount * marketPerStar);
  const serviceFee = Math.ceil(amount / 50) * 20000;
  const total = Math.round(marketTotal + serviceFee);
  return { marketPerStar, marketTotal, serviceFee, total, blocks:Math.ceil(amount / 50) };
}
function quoteUpdatedLabel(rate) {
  const time = new Date(rate.updatedAt || Date.now()).toLocaleTimeString("fa-IR", { hour:"2-digit", minute:"2-digit", timeZone:"Asia/Tehran" });
  return `${time}${rate.stale ? " · آخرین نرخ ذخیره‌شده (داده زنده موقتاً در دسترس نیست)" : " · نرخ تازه‌شده بازار"}`;
}
function shopPreview(flow, profile) {
  const d = flow.data;
  const lines = Object.entries(d).filter(([k]) => k !== "_total" && k !== "_cost").map(([k,v]) => `• ${k}: ${v}`).join("\n");
  return `🧾 پیش‌نمایش سفارش\n\n👤 ${[profile.first_name,profile.last_name].filter(Boolean).join(" ") || "کاربر"}\n🆔 ${profile.id}\n🔗 ${profile.username ? "@"+profile.username : "بدون یوزرنیم"}\n\n${lines}\n\nاگه اطلاعات درسته، ثبت سفارش رو بزن. ❤️`;
}
async function createBotShopOrder(ctx, flow) {
  const profile = publicProfile(ctx.from), uid = String(profile.id);
  const id = "SP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
  const now = Date.now(), details = { ...flow.data, "ثبت از": "ربات تلگرام" };
  const total = Number(flow.data._total || 0);
  const costTotal = Number(flow.data._cost);
  const hasCostBasis = Number.isSafeInteger(costTotal) && costTotal >= 0;
  const coupon = flow.coupon ? accountData.coupons?.[flow.coupon.code] : null;
  if (flow.coupon && (!coupon || !coupon.active || (coupon.ownerUserId && String(coupon.ownerUserId) !== uid) || (accountData.couponUsed?.[flow.coupon.code] || []).includes(uid) || (coupon.maxUses && Number(coupon.used || 0) >= coupon.maxUses))) {
    const err = new Error("کد تخفیف دیگر قابل استفاده نیست. سفارش رو دوباره بررسی کن."); err.code = "COUPON_INVALID"; throw err;
  }
  delete details._total;
  delete details._cost;
  // Every fixed-price customer order uses the wallet, except TON sell requests and quote-required orders.
  const isSale = String(flow.kind || "").includes("فروش TON");
  const shouldDebit = !isSale && Number.isSafeInteger(total) && total > 0;
  const balance = Number(accountData.balances[uid] || 0);
  if (shouldDebit && balance < total) {
    const err = new Error(`موجودی ناکافی است. موجودی فعلی: ${balance.toLocaleString("fa-IR")} تومان؛ مبلغ سفارش: ${total.toLocaleString("fa-IR")} تومان.`);
    err.code = "INSUFFICIENT_BALANCE";
    throw err;
  }
  const order = { id, userId:uid, profile, type:flow.kind, details, total:total > 0 ? total : null,
    costTotal:hasCostBasis ? costTotal : null,
    paymentMethod:shouldDebit ? "balance" : null, paymentStatus:shouldDebit ? "paid" : (total > 0 ? "awaiting_payment" : "quote_required"),
    status:"pending", createdAt:now, updatedAt:now, statusHistory:[{status:"pending",at:now}] };
  if (shouldDebit) {
    accountData.balances[uid] = balance - total;
    accountData.ledger.push({id:"LD"+id,userId:uid,type:"purchase",amount:-total,orderId:id,description:`پرداخت ${flow.kind} از موجودی کیف پول`,createdAt:now});
  }
  orders.push(order);
  if (flow.coupon && coupon) {
    coupon.used = Number(coupon.used || 0) + 1;
    accountData.couponUsed ||= {};
    accountData.couponUsed[flow.coupon.code] ||= [];
    accountData.couponUsed[flow.coupon.code].push(uid);
  }
  try { if (shouldDebit || flow.coupon) saveAccountData(); saveOrders(); }
  catch (persistError) {
    orders.pop();
    if (shouldDebit) { accountData.balances[uid] = balance; accountData.ledger.pop(); }
    if (flow.coupon && coupon) {
      coupon.used = Math.max(0, Number(coupon.used || 0) - 1);
      accountData.couponUsed[flow.coupon.code] = (accountData.couponUsed[flow.coupon.code] || []).filter(x => x !== uid);
    }
    throw persistError;
  }
  const detailLines = Object.entries(details).map(([k,v]) => `• ${k}: ${v}`).join("\n");
  const message = `🕷 سفارش جدید Spider man\n🧾 کد: ${id}\n👤 نام: ${[profile.first_name,profile.last_name].filter(Boolean).join(" ") || "ثبت نشده"}\n🆔 آیدی عددی: ${profile.id}\n🔗 یوزرنیم: ${profile.username ? "@"+profile.username : "ندارد"}\n🕒 زمان ثبت: ${new Date(now).toLocaleString("fa-IR", {timeZone:"Asia/Tehran"})}\n\n📦 نوع سفارش: ${flow.kind}\n${detailLines}\n\n💰 مبلغ: ${total > 0 ? total.toLocaleString("fa-IR") + " تومان" : "نیازمند استعلام مدیریت"}\n${shouldDebit ? `✅ پرداخت از کیف پول انجام شد\n💳 موجودی باقی‌مانده: ${accountData.balances[uid].toLocaleString("fa-IR")} تومان` : "⏳ وضعیت: در انتظار بررسی"}`;
  try { await bot.telegram.sendMessage(ADMIN_CHAT_ID, message, orderKeyboard(id,"pending")); }
  catch (error) { console.error("Bot shop admin notification failed:", error.message); }
  return { id, balance:accountData.balances[uid] ?? balance, debited:shouldDebit };
}

bot.action("menu:buy_ton", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  startShopFlow(ctx,"خرید TON","amount");
  const rate = await currentTonToman();
  if (!rate?.rateToman) return ctx.reply("🟢 برای خرید TON آماده‌ای؟\n\nفعلاً دریافت نرخ بازار با مشکل روبه‌رو شده. چند لحظه دیگه دوباره امتحان کن؛ قبل از ثبت سفارش، مبلغ دقیق بهت نمایش داده می‌شه. ❤️", MAIN_MENU);
  return ctx.reply(`🟢 خرید TON از Spider man\n\n📊 نرخ روز بازار: هر ۱ TON حدود ${rate.rateToman.toLocaleString("fa-IR")} تومان\n🕒 بروزرسانی: ${quoteUpdatedLabel(rate)}\n💰 نرخ فروش فروشگاه: هر ۱ TON حدود ${(rate.rateToman + 20000).toLocaleString("fa-IR")} تومان\n\n✍️ مقدار TON موردنظرت رو وارد کن؛ مثلاً 2.5\nبعدش مبلغ تقریبی، آدرس ولت و جزئیات سفارش رو مرحله‌به‌مرحله ازت می‌گیریم.\n\n↩️ برای لغو هر زمان /cancel رو بفرست.`, MAIN_MENU);
});
bot.action("menu:sell_ton", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  startShopFlow(ctx,"فروش TON","amount");
  const rate = await currentTonToman(true);
  if (!rate?.rateToman) return ctx.reply("⚠️ نرخ لحظه‌ای بازار TON فعلاً در دسترس نیست. چند لحظه بعد دوباره تلاش کن.");
  return ctx.reply(`🔵 فروش TON به Spider man\n\n📊 نرخ روز بازار هر TON: ${rate.rateToman.toLocaleString("fa-IR")} تومان\n💰 نرخ خرید ما از شما: ${rate.rateToman.toLocaleString("fa-IR")} تومان برای هر TON\n\nمقدار TON که قصد فروشش رو داری وارد کن. مبلغ نهایی پس از بررسی انتقال تأیید می‌شه.\n\n🔐 نکات امنیتی:\n• فقط از همین ربات و آدرس مقصدی که در ادامه نمایش داده می‌شه استفاده کن.\n• قبل از تأیید انتقال، آدرس مقصد و مقدار TON رو داخل Tonkeeper بررسی کن.\n• عبارت بازیابی، رمز کیف پول و کدهای امنیتی رو برای هیچ‌کس ارسال نکن.\n• تا زمان تأیید تراکنش توسط مدیریت، رسیدگی و تسویه نهایی انجام نمی‌شه.\n\nبرای لغو /cancel رو بزن.`);
});
bot.action("menu:stars", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  startShopFlow(ctx,"خرید Telegram Stars","stars_amount");
  const rate = await currentTonToman(true);
  if (!rate?.rateToman || !rate.tonUsd) {
    return ctx.reply("⭐ خوش اومدی به بخش خرید Telegram Stars!\n\nبرای اینکه قیمت رو دقیق و بر اساس نرخ روز حساب کنیم، فعلاً باید چند لحظه صبر کنیم تا اطلاعات بازار دریافت بشه. لطفاً کمی بعد دوباره روی «خرید استارز» بزن. ❤️", MAIN_MENU);
  }
  const sample = starsPriceBreakdown(50, rate);
  return ctx.reply(`⭐ خرید Telegram Stars از Spider man\n\n✨ استارز برای هدیه‌دادن، خرید امکانات تلگرام و استفاده از قابلیت‌های مختلف تلگرام کاربرد داره.\n\n📌 حداقل سفارش: ۵۰ استارز\n📊 مبنای قیمت: نرخ روز TON و معادل دلاری هر استارز\n💱 ارزش روز ۵۰ استارز: ${sample.marketTotal.toLocaleString("fa-IR")} تومان\n🛍 هزینه خدمات و ثبت سفارش: ${sample.serviceFee.toLocaleString("fa-IR")} تومان\n💰 قیمت نهایی ۵۰ استارز: ${sample.total.toLocaleString("fa-IR")} تومان\n\n🕒 آخرین بروزرسانی نرخ: ${quoteUpdatedLabel(rate)}\n\n✍️ حالا تعداد استارز موردنیازت رو به عدد وارد کن؛ مثلاً ۵۰ یا ۱۰۰. بعد از واردکردن تعداد، ریز محاسبه و مبلغ نهایی رو قبل از ثبت سفارش بهت نشون می‌دیم.\n\n↩️ برای لغو، /cancel رو بفرست. ❤️`);
});
bot.action("menu:gifts", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  const giftButtons = SHOP_GIFTS.map(g =>
    Markup.button.callback(`${g.emoji} ${g.title}`, `shop:gift:${g.key}`)
  );
  const rows = [];
  for (let i = 0; i < giftButtons.length; i += 2) {
    rows.push(giftButtons.slice(i, i + 2));
  }
  return ctx.reply(
    "🎁 گیفت موردنظرت رو انتخاب کن:",
    Markup.inlineKeyboard(rows)
  );
});
bot.action("menu:premium", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  return ctx.reply("💎 انتخاب مدت پرمیوم\n\nفعلاً پرمیوم یک‌ماهه غیرفعاله؛ کدوم پلن رو می‌خوای؟", Markup.inlineKeyboard([
    [Markup.button.callback("۳ ماهه · گیفت", "shop:premium:3")],
    [Markup.button.callback("۶ ماهه · گیفت", "shop:premium:6")],
    [Markup.button.callback("۱۲ ماهه · گیفت", "shop:premium:12")]
  ]));
});
bot.action("menu:wallet", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  const rate = await currentTonToman();
  if (!rate?.rateToman) return ctx.reply("⚠️ نرخ بازار فعلاً در دسترس نیست. کمی بعد دوباره امتحان کن.");
  const cost = Math.round(rate.rateToman * 0.1);
  const price = cost + 20000;
  startShopFlow(ctx,"درخواست باز کردن ولت تلگرام","recipient",{"سرویس":"باز کردن ولت تلگرام · شامل ۰٫۱ TON","مبلغ محاسبه‌شده":price.toLocaleString("fa-IR")+" تومان","_total":price,"_cost":cost});
  return ctx.reply(`👛 درخواست باز کردن ولت تلگرام\n💰 هزینه تقریبی: ${price.toLocaleString("fa-IR")} تومان\n\nیوزرنیم تلگرام یا آدرس ولتی که می‌خوای براش راهنمایی دریافت کنی رو بفرست.`);
});

bot.action(/^shop:gift:(teddy|christmas_teddy|heart|rose|giftbox|cake|rocket|wine|bouquet|diamond|ring|trophy)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const gift = SHOP_GIFTS.find(g => g.key === ctx.match[1]);
  const rate = await currentTonToman(true);
  if (!rate?.rateToman || !rate?.tonUsd) return ctx.reply("⚠️ نرخ بازار برای محاسبه بهای تمام‌شده گیفت در دسترس نیست. کمی بعد دوباره امتحان کن.");
  const marketPerStar = rate.rateToman * (0.015 / rate.tonUsd);
  const cost = Math.round(gift.stars * marketPerStar);
  const price = gift.price || Math.round(1000 * marketPerStar + 20 * 20000);
  startShopFlow(ctx,`خرید ${gift.title}`,"recipient",{"گیفت":gift.title,"تعداد ستاره":gift.stars,"مبلغ":price.toLocaleString("fa-IR")+" تومان","_total":price,"_cost":cost});
  return ctx.reply(`${gift.featured ? "🌟 فروش ویژه!\n" : ""}🎁 انتخابت ثبت شد: ${gift.title}\n⭐ تعداد ستاره گیفت: ${gift.stars.toLocaleString("fa-IR")}\n💰 مبلغ سفارش: ${price.toLocaleString("fa-IR")} تومان\n\n📨 حالا یوزرنیم تلگرام گیرنده رو بفرست؛ با @ یا بدون @.\nمثلاً: @username\n\nقبل از ثبت نهایی، خلاصه سفارش رو برای تأیید بهت نشون می‌دیم. ❤️`);
});
bot.action(/^shop:gift_hide:(yes|no)$/, async (ctx) => {
  const uid = String(ctx.from.id), flow = shopFlows.get(uid);
  if (!flow || !String(flow.kind || "").startsWith("خرید گیفت") || flow.stage !== "gift_hide_choice") {
    return ctx.answerCbQuery("این مرحله از سفارش فعال نیست.", { show_alert:true });
  }
  const hide = ctx.match[1] === "yes";
  flow.data["ارسال به‌صورت هاید"] = hide ? "بله" : "خیر";
  flow.stage = "gift_comment";
  shopFlows.set(uid, flow);
  await ctx.answerCbQuery();
  return ctx.reply(
    "💬 دوست داری همراه گیفت کامنت هم ارسال بشه؟\n\nمتن کامنتت رو در پیام بعدی بفرست؛ اگر کامنت نمی‌خوای، دکمه «بدون کامنت» رو بزن.",
    Markup.inlineKeyboard([[Markup.button.callback("بدون کامنت", "shop:gift_comment:skip")]])
  );
});

bot.action("shop:gift_comment:skip", async (ctx) => {
  const uid = String(ctx.from.id), flow = shopFlows.get(uid);
  if (!flow || !String(flow.kind || "").startsWith("خرید گیفت") || flow.stage !== "gift_comment") {
    return ctx.answerCbQuery("این مرحله از سفارش فعال نیست.", { show_alert:true });
  }
  flow.data["کامنت گیفت"] = "بدون کامنت";
  flow.stage = "coupon";
  shopFlows.set(uid, flow);
  await ctx.answerCbQuery();
  return ctx.reply("🎟 کد تخفیف داری؟ اگر کد نداری، بنویس «ندارم» تا سفارش ادامه پیدا کنه.");
});

bot.action(/^shop:premium:(3|6|12)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const months = ctx.match[1];
  const fragmentUsd = { "3": 11.99, "6": 15.99, "12": 28.99 }[months];
  const rate = await currentTonToman(true);
  if (!rate?.rateToman || !rate?.tonUsd) {
    return ctx.reply("⚠️ نرخ لحظه‌ای TON برای محاسبه قیمت پرمیوم در دسترس نیست. لطفاً کمی بعد دوباره انتخاب کن. ❤️");
  }

  // Fragment lists Premium gifts in USD; convert that amount to its TON equivalent
  // using the live TON/USD quote, then add 14,000 Toman per TON as requested.
  const fragmentTon = fragmentUsd / rate.tonUsd;
  const saleRatePerTon = rate.rateToman + 14000;
  const price = Math.round(fragmentTon * saleRatePerTon);
  const priceLabel = price.toLocaleString("fa-IR");
  const tonLabel = fragmentTon.toFixed(2);
  startShopFlow(ctx, `Telegram Premium ${months} ماهه (گیفت)`, "recipient", {
    "مدت": months + " ماه",
    "روش تحویل": "گیفت",
    "قیمت پایه فرگمنت": `${fragmentUsd.toFixed(2)} دلار`,
    "معادل قیمت فرگمنت": `${tonLabel} TON`,
    "نرخ بازار هر TON": rate.rateToman.toLocaleString("fa-IR") + " تومان",
    "نرخ فروش هر TON با سود": saleRatePerTon.toLocaleString("fa-IR") + " تومان",
    "مبلغ": priceLabel + " تومان",
    "_total": price,
    "_cost": Math.round(fragmentTon * rate.rateToman)
  });
  return ctx.reply(`💎 پلن تلگرام پرمیوم ${months} ماهه انتخاب شد.

📊 قیمت پایه فرگمنت: ${fragmentUsd.toFixed(2)} دلار
◈ معادل تقریبی: ${tonLabel} TON
💱 نرخ محاسبه هر TON با سود: ${saleRatePerTon.toLocaleString("fa-IR")} تومان
💰 قیمت نهایی: ${priceLabel} تومان
🕒 نرخ بازار: ${quoteUpdatedLabel(rate)}

📨 اول یوزرنیم تلگرام گیرنده رو با @ یا بدون @ بفرست؛ بعدش شماره تماس رو هم می‌گیریم تا برای هماهنگی سفارش باهات در ارتباط باشیم. ❤️`);
});
bot.action("ton_sell:transferred", async (ctx) => {
  const uid = String(ctx.from.id), flow = shopFlows.get(uid);
  if (!flow || flow.kind !== "فروش TON" || flow.stage !== "ton_transfer") return ctx.answerCbQuery("درخواست فروش فعالی پیدا نشد.", { show_alert:true });
  await ctx.answerCbQuery();
  flow.stage = "bank_first"; shopFlows.set(uid, flow);
  return ctx.reply("✅ متوجه شدم. برای ثبت درخواست تسویه، نام خودت رو وارد کن:");
});

bot.action("ton_sell:submit", async (ctx) => {
  const uid = String(ctx.from.id), flow = shopFlows.get(uid);
  if (!flow || flow.kind !== "فروش TON" || flow.stage !== "settlement_confirm") return ctx.answerCbQuery("اطلاعات تسویه پیدا نشد.", { show_alert:true });
  await ctx.answerCbQuery();
  const profile = publicProfile(ctx.from), now = Date.now();
  const id = "SP" + now.toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
  const details = { ...flow.data };
  delete details._total; delete details._amountTon;
  details["نام"] = flow.bankFirst;
  details["نام خانوادگی"] = flow.bankLast;
  // Full card number is sent to the admin privately, but only a masked value is kept in the order file.
  details["شماره کارت"] = "**** **** **** " + flow.bankCard.slice(-4);
  details["وضعیت انتقال"] = "کاربر اعلام کرده انتقال انجام شده؛ نیازمند بررسی شبکه توسط مدیریت";
  const total = Number(flow.data._total || 0);
  const order = { id, userId:uid, profile, type:"فروش TON به ما", details, total:total > 0 ? total : null,
    paymentMethod:"ton_transfer", paymentStatus:"awaiting_verification", status:"pending", createdAt:now, updatedAt:now,
    statusHistory:[{status:"pending",at:now}] };
  orders.push(order);
  try { saveOrders(); }
  catch (error) { orders.pop(); console.error("TON sell order save failed:", error.message); return ctx.reply("⚠️ ثبت درخواست انجام نشد. اطلاعاتت پاک نشده؛ دوباره روی ارسال برای تسویه بزن."); }
  const message = `🔵 درخواست فروش TON و تسویه بانکی\n🧾 کد پیگیری: ${id}\n👤 نام تلگرام: ${[profile.first_name,profile.last_name].filter(Boolean).join(" ") || "ثبت نشده"}\n🆔 آیدی عددی: ${profile.id}\n🔗 یوزرنیم: ${profile.username ? "@"+profile.username : "ندارد"}\n🕒 ساعت ثبت: ${new Date(now).toLocaleString("fa-IR", {timeZone:"Asia/Tehran"})}\n\n◈ مقدار فروش: ${flow.data["مقدار"]}\n💰 مبلغ تخمینی تسویه: ${total.toLocaleString("fa-IR")} تومان\n\n👤 نام صاحب کارت: ${flow.bankFirst} ${flow.bankLast}\n💳 شماره کارت: ${flow.bankCard}\n\n⚠️ وضعیت: ادعای انتقال ثبت شد؛ پیش از تسویه، تراکنش و دریافت وجه باید توسط مدیریت بررسی شود.`;
  try { await bot.telegram.sendMessage(ADMIN_CHAT_ID, message, orderKeyboard(id,"pending")); }
  catch (error) { console.error("TON sell admin notification failed:", error.message); }
  shopFlows.delete(uid);
  return ctx.reply(`✅ اطلاعات بانکی شما برای پشتیبانی مالی ارسال شد.\n\n🧾 کد پیگیری: ${id}\n⏳ وضعیت: در انتظار بررسی انتقال و تسویه توسط مدیریت.`, MAIN_MENU);
});

bot.action("shop:cancel", async (ctx) => { shopFlows.delete(String(ctx.from.id)); await ctx.answerCbQuery("لغو شد"); return ctx.reply("درخواست لغو شد. هر وقت خواستی از منوی اصلی شروع کن. 🕷", MAIN_MENU); });
bot.action("shop:confirm", async (ctx) => {
  const uid = String(ctx.from.id), flow = shopFlows.get(uid);
  if (!flow || flow.stage !== "confirm") return ctx.answerCbQuery("سفارشی برای ثبت پیدا نکردم.");
  await ctx.answerCbQuery();
  try {
    const result = await createBotShopOrder(ctx, flow);
    shopFlows.delete(uid);
    return ctx.reply(`✅ سفارشت ثبت شد!\n\n🧾 کد پیگیری: ${result.id}\n${result.debited ? `💳 مبلغ از موجودی کم شد.\n💰 موجودی باقی‌مانده: ${result.balance.toLocaleString("fa-IR")} تومان\n` : ""}⏳ وضعیت: در انتظار بررسی مدیریت\n\nنتیجه از همین ربات بهت اطلاع داده می‌شه. ❤️`, MAIN_MENU);
  } catch (error) { console.error("Bot order creation failed:",error.message); return ctx.reply(error.code === "INSUFFICIENT_BALANCE" ? `❌ ${error.message}\n\nبرای ادامه، اول کیف پولت رو شارژ کن.` : error.code === "COUPON_INVALID" ? `⚠️ ${error.message}` : "⚠️ ثبت سفارش انجام نشد. کمی بعد دوباره تلاش کن."); }
});

bot.action("menu:orders", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  const mine = orders
    .filter(o => String(o.userId) === String(ctx.from.id))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 10);
  if (!mine.length) {
    return ctx.reply(
      "📦 هنوز سفارشی که به همین حساب تلگرامت متصل باشه پیدا نکردم.\n\nاگر سفارشت رو داخل سایت و با ورود به تلگرام ثبت کردی، کمی بعد دوباره امتحان کن.",
      MAIN_MENU
    );
  }
  const statusNames = { pending: "⏳ در انتظار بررسی", processing: "⏳ در انتظار بررسی", shipped: "⏳ در انتظار بررسی", completed: "✅ دریافت شد", rejected: "❌ رد شد / در صورت پرداخت از کیف پول، وجه برگشت داده شد" };
  const lines = mine.map(o =>
    `🧾 ${o.id}\n📌 ${statusNames[o.status] || o.status}\n🛍 ${o.type || "سفارش"}`
  );
  return ctx.reply(`📦 آخرین سفارش‌های تو:\n\n${lines.join("\n\n")}\n\nبرای جزئیات بیشتر، بخش حساب کاربری سایت رو ببین.`, MAIN_MENU);
});

bot.action("menu:support", async (ctx) => {
  try { await ctx.answerCbQuery(); } catch (_) {}
  supportWaiting.add(ctx.from.id);
  await ctx.reply(
    "☎️ پشتیبانی Spider Man\n\nپیامت رو در یک پیام بفرست؛ درخواستت مستقیم برای پشتیبانی ارسال می‌شه. لطفاً اطلاعات حساس مثل رمز عبور یا کد ورودت رو ارسال نکن.\n\nبرای لغو، /cancel رو بزن."
  );
});

bot.command("cancel", (ctx) => {
  if (String(ctx.from?.id) === String(ADMIN_CHAT_ID)) {
    waitingForBroadcastText = false;
    pendingBroadcastText = null;
    pendingBroadcastMessageId = null;
  }
  supportWaiting.delete(ctx.from.id);
  topupFlows.delete(String(ctx.from.id));
  shopFlows.delete(String(ctx.from.id));
  return ctx.reply("درخواست لغو شد. هر وقت خواستی از منوی اصلی شروع کن. 🕷", MAIN_MENU);
});


// پاسخ‌گوی نرخ در گروه‌های تلگرام — فقط پیام‌های مرتبط با TON و Stars
const groupQuoteCooldown = new Map();
function normalizeGroupDigits(value) {
  return String(value || "")
    .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/٫/g, ".");
}
function formatToman(value) {
  return Math.round(Number(value) || 0).toLocaleString("fa-IR") + " تومان";
}
function formatVolume(value) {
  if (!(Number(value) > 0)) return "در داده بازار موجود نیست";
  return Number(value).toLocaleString("fa-IR", { maximumFractionDigits: 2 }) + " تومان";
}
function extractGroupQuote(text) {
  // فقط پیام کوتاهِ «عدد + واحد» پاسخ داده شود؛ وجود کلمه TON/استارز
  // در متن‌های عادی یا جمله‌های طولانی نباید باعث پاسخ خودکار شود.
  const raw = normalizeGroupDigits(text).trim().toLowerCase();
  const tonMatch = raw.match(/^(\d+(?:\.\d+)?)\s*(?:ton|تون|تن)$/i);
  if (tonMatch) {
    const amount = Number(tonMatch[1]);
    return Number.isFinite(amount) && amount > 0 && amount <= 100000
      ? { type: "ton", amount }
      : null;
  }
  const starsMatch = raw.match(/^(\d+)\s*(?:stars?|استارز|ستاره)$/i);
  if (starsMatch) {
    const amount = Number(starsMatch[1]);
    return Number.isSafeInteger(amount) && amount > 0 && amount <= 1000000
      ? { type: "stars", amount }
      : null;
  }
  return null;
}
async function buildGroupQuoteText(request) {
  const quote = await currentTonToman();
  if (!quote?.rateToman) return "⚠️ دریافت نرخ لحظه‌ای بازار فعلاً ممکن نیست. لطفاً کمی بعد دوباره بپرس.";
  const staleNote = quote.stale ? "\n⚠️ آخرین نرخ ذخیره‌شده است و ممکنه لحظه‌ای نباشه." : "";
  const updated = new Date(quote.updatedAt || Date.now()).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
  if (request.type === "ton") {
    const market = Math.round(request.amount * quote.rateToman);
    const shop = Math.round(request.amount * (quote.rateToman + 20000));
    return `🕷 SPIDER MAN | نرخ‌نامه TON

◈ مقدار درخواستی: ${request.amount.toLocaleString("fa-IR")} TON

📊 نرخ روز بازار
هر ۱ TON:
${formatToman(quote.rateToman)}
ارزش ${request.amount.toLocaleString("fa-IR")} TON:
${formatToman(market)}

🕸 قیمت فروش Spider Shop
هر ۱ TON:
${formatToman(quote.rateToman + 20000)}
جمع سفارش:
${formatToman(shop)}

📈 حجم معاملات ۲۴ ساعته TON
${formatVolume(quote.volume24hToman)}

🕒 آخرین بروزرسانی: ${updated}
🔎 منبع نرخ: ${quote.exchange || "بازار"}${staleNote}

✨ برای ثبت سفارش و جزئیات بیشتر، از ربات خصوصی یا فروشگاه استفاده کن.
🕸 Spider man`;
  }
  if (!quote.tonUsd) return "⚠️ نرخ دلاری TON برای محاسبه نرخ بازار استارز در دسترس نیست. کمی بعد دوباره امتحان کن.";
  const marketPerStar = quote.rateToman * (0.015 / quote.tonUsd);
  const marketTotal = Math.round(request.amount * marketPerStar);
  const shopTotal = Math.round(marketTotal + Math.ceil(request.amount / 50) * 20000);
  const shopPerStar = shopTotal / request.amount;
  return `🕷 SPIDER MAN | نرخ‌نامه Telegram Stars

⭐ تعداد درخواستی: ${request.amount.toLocaleString("fa-IR")} استارز

📊 ارزش روز بازار
هر استارز: ${formatToman(marketPerStar)}
مجموع: ${formatToman(marketTotal)}

🕸 قیمت Spider Shop
هر استارز: ${formatToman(shopPerStar)}
مجموع قابل سفارش: ${formatToman(shopTotal)}

🧮 محاسبه بر اساس نرخ روز TON و معادل دلاری استارز انجام شده؛ هزینه فروشگاه در مبلغ نهایی لحاظ شده است.
🕒 آخرین بروزرسانی: ${updated}${staleNote}

✨ برای ثبت سفارش، به ربات خصوصی Spider man پیام بده.
🕸 Spider man`;
}
bot.on("text", async (ctx, next) => {
  if (!["group", "supergroup"].includes(ctx.chat?.type)) return next();
  if (ctx.from?.is_bot) return next();
  const message = String(ctx.message?.text || "").trim();
  if (message.startsWith("/")) return next();
  const request = extractGroupQuote(message);
  if (!request) return next();
  const cooldownKey = `${ctx.chat.id}:${ctx.from.id}`;
  const last = groupQuoteCooldown.get(cooldownKey) || 0;
  if (Date.now() - last < 2500) return next();
  groupQuoteCooldown.set(cooldownKey, Date.now());
  try {
    const answer = await buildGroupQuoteText(request);
    await ctx.reply(answer, { reply_to_message_id: ctx.message.message_id, allow_sending_without_reply: true });
  } catch (error) {
    console.error("Group quote reply failed:", error.message);
    await ctx.reply("⚠️ الان نتونستم نرخ رو دریافت کنم؛ چند لحظه دیگه دوباره امتحان کن.", {
      reply_to_message_id: ctx.message.message_id, allow_sending_without_reply: true
    });
  }
});
bot.command("rates", async (ctx) => {
  if (!["group", "supergroup"].includes(ctx.chat?.type)) return ctx.reply("برای نرخ‌نامه گروه، این دستور رو داخل گروه بفرست.");
  try { return ctx.reply(await buildGroupQuoteText({ type: "ton", amount: 1 })); }
  catch (_) { return ctx.reply("⚠️ نرخ‌نامه فعلاً در دسترس نیست."); }
});
bot.command("stars", async (ctx) => {
  if (!["group", "supergroup"].includes(ctx.chat?.type)) return ctx.reply("این دستور برای نرخ‌گیری داخل گروهه.");
  const amount = Number(normalizeGroupDigits(ctx.message.text.split(/\s+/)[1] || "50"));
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000) return ctx.reply("نمونه: /stars 70");
  try { return ctx.reply(await buildGroupQuoteText({ type: "stars", amount })); }
  catch (_) { return ctx.reply("⚠️ نرخ استارز فعلاً در دسترس نیست."); }
});

bot.on("text", async (ctx, next) => {
  const uid = String(ctx.from.id), flow = topupFlows.get(uid);
  if (!flow) return next();
  const value = String(ctx.message.text || "").trim();
  if (value.startsWith("/")) return next();
  if (flow.stage === "amount" && flow.method === "card") {
    const amount = parseBotNumber(value);
    if (!Number.isSafeInteger(amount) || amount < 10000) return ctx.reply("⚠️ مبلغ معتبر نیست. مبلغ رو به تومان و حداقل ۱۰٬۰۰۰ وارد کن.");
    const remaining = Math.max(0, cardTopupDailyLimit(uid) - cardTopupUsedToday(uid));
    if (amount > remaining) return ctx.reply(`⛔ مبلغ واردشده بیشتر از سقف باقی‌مانده امروز شماست.\nسقف باقی‌مانده: ${remaining.toLocaleString("fa-IR")} تومان\n\n🔐 برای افزایش سقف کارت‌به‌کارت، احراز هویت حساب کاربری لازمه.`, Markup.inlineKeyboard([[Markup.button.callback("🔐 درخواست احراز هویت", "customer_kyc")]]));
    flow.amountToman = amount; flow.stage = "receipt"; topupFlows.set(uid, flow);
    return ctx.reply(`📸 مبلغ ${amount.toLocaleString("fa-IR")} تومان ثبت شد.\n\nحالا تصویر واضح رسید کارت‌به‌کارت رو به‌صورت عکس ارسال کن. اطلاعات مبلغ، تاریخ و وضعیت موفق تراکنش باید خوانا باشه. شارژ پس از بررسی مدیریت انجام می‌شه.`);
  }
  if (flow.stage === "amount" && flow.method === "ton") {
    const amountTon = parseBotNumber(value);
    if (!Number.isFinite(amountTon) || amountTon <= 0 || amountTon > 100000) return ctx.reply("⚠️ مقدار TON معتبر نیست؛ مثل 2.5 وارد کن.");
    const rate = await currentTonToman();
    if (!rate?.rateToman) return ctx.reply("⚠️ نرخ TON فعلاً در دسترس نیست. چند لحظه دوباره تلاش کن.");
    flow.amountTon = amountTon; flow.rateToman = rate.rateToman; flow.amountToman = Math.round(amountTon * rate.rateToman); flow.stage = "transfer"; topupFlows.set(uid, flow);
    return ctx.reply(`◈ جزئیات افزایش موجودی با TON\n\nمقدار: ${amountTon} TON\n💱 نرخ محاسبه: ${rate.rateToman.toLocaleString("fa-IR")} تومان\n💰 ارزش تقریبی شارژ: ${flow.amountToman.toLocaleString("fa-IR")} تومان\n📥 آدرس مقصد: ${TON_SELL_WALLET}\n\nبا دکمه زیر Tonkeeper باز می‌شه و مقدار و آدرس آماده است. بعد از انتقال به ربات برگرد و «انتقال دادم» رو بزن.`, Markup.inlineKeyboard([[Markup.button.url("◈ انتقال خودکار با Tonkeeper", tonkeeperTransferUrl(amountTon))],[Markup.button.callback("✅ انتقال دادم", "wallet_ton:transferred")],[Markup.button.callback("❌ لغو", "shop:cancel")]]));
  }
  if (flow.stage === "tx_hash" && flow.method === "ton") {
    if (value.length < 8 || value.length > 180) return ctx.reply("⚠️ شناسه تراکنش معتبر وارد کن.");
    const result = await createBotTopup(ctx, "ton", flow.amountToman, `${flow.amountTon} TON (حدود ${flow.amountToman.toLocaleString("fa-IR")} تومان)`, `TX: ${value} | ثبت از ربات`);
    topupFlows.delete(uid);
    return ctx.reply(`✅ درخواست شارژ TON ثبت شد.\n\n🧾 کد پیگیری: ${result.id}\n◈ مقدار: ${flow.amountTon} TON\n💰 مبلغ محاسبه‌شده: ${flow.amountToman.toLocaleString("fa-IR")} تومان\n⏳ وضعیت: در انتظار بررسی تراکنش توسط مدیریت.`, MAIN_MENU);
  }
  return next();
});

bot.on("text", async (ctx, next) => {
  const uid = String(ctx.from.id), flow = shopFlows.get(uid);
  if (!flow) return next();
  const value = String(ctx.message.text || "").trim();
  if (value.startsWith("/")) return next();
  const num = parseBotNumber(value);
  if (flow.stage === "amount" && (flow.kind === "خرید TON" || flow.kind === "فروش TON")) {
    if (!Number.isFinite(num) || num <= 0 || num > 100000 || (flow.kind === "فروش TON" && num < 0.01)) return ctx.reply("⚠️ مقدار واردشده معتبر نیست. مقدار TON رو دوباره وارد کن.");
    const rate = await currentTonToman();
    if (!rate?.rateToman) return ctx.reply("⚠️ نرخ بازار TON فعلاً در دسترس نیست. چند لحظه بعد دوباره تلاش کن.");
    const total = flow.kind === "خرید TON" ? Math.round(num * (rate.rateToman + 20000)) : Math.round(num * rate.rateToman);
    flow.data = { "مقدار": num + " TON", "نرخ بازار هر TON": rate.rateToman.toLocaleString("fa-IR") + " تومان", "مبلغ تخمینی": total.toLocaleString("fa-IR") + " تومان", _total: total };
    if (flow.kind === "خرید TON") { flow.stage = "wallet"; shopFlows.set(uid,flow); return ctx.reply(`✅ مقدار سفارش ثبت شد: ${num} TON\n💰 مبلغ تقریبی: ${total.toLocaleString("fa-IR")} تومان\n\n📥 حالا آدرس کیف پول TON که می‌خوای ارز بهش ارسال بشه رو بفرست. لطفاً آدرس رو با دقت بررسی کن تا اشتباهی پیش نیاد.\n\nهر وقت خواستی هم می‌تونی با /cancel فرایند رو لغو کنی. ❤️`); }
    flow.data["نرخ فروش هر TON"] = rate.rateToman.toLocaleString("fa-IR") + " تومان";
    flow.data["آدرس مقصد"] = TON_SELL_WALLET;
    flow.data["_amountTon"] = num;
    flow.stage = "ton_transfer"; shopFlows.set(uid,flow);
    return ctx.reply(`🔵 جزئیات انتقال TON\n\n◈ مقدار انتقال: ${num} TON\n💱 نرخ فروش هر TON: ${rate.rateToman.toLocaleString("fa-IR")} تومان\n💰 مبلغ تخمینی تسویه: ${total.toLocaleString("fa-IR")} تومان\n\n📥 آدرس مقصد:\n${TON_SELL_WALLET}\n\n⚠️ قبل از انتقال، آدرس و مقدار را داخل Tonkeeper دوباره بررسی کن. انتقال فقط به همین آدرس انجام شود. پس از انتقال، به ربات برگرد و «انتقال دادم» را بزن.`, tonSellTransferKeyboard(num));
  }
  if (flow.stage === "wallet" && flow.kind === "خرید TON") {
    if (value.length < 20 || value.length > 150) return ctx.reply("⚠️ آدرس ولت معتبر به نظر نمی‌رسه؛ آدرس کامل رو دوباره بفرست.");
    flow.data["آدرس ولت دریافت‌کننده"] = value; flow.stage = "memo"; shopFlows.set(uid,flow);
    return ctx.reply("📝 یه مورد دیگه مونده!\n\nاگر کیف پولت برای دریافت TON به Memo یا Comment نیاز داره، همون متن رو اینجا بفرست. اگر نیازی نداره، فقط بنویس «ندارد».\n\n⚠️ اگر مطمئن نیستی، قبل از ثبت سفارش از پشتیبانی راهنمایی بگیر.");
  }
  if (flow.stage === "memo" && flow.kind === "خرید TON") {
    flow.data["کامنت / Memo"] = value.slice(0,180); flow.stage = "coupon"; shopFlows.set(uid,flow);
    return ctx.reply("🎟 کد تخفیف داری؟ واردش کن؛ اگر نداری بنویس «ندارم».");
  }
  if (flow.kind === "فروش TON" && flow.stage === "bank_first") {
    if (value.length < 2 || value.length > 60 || /\d/.test(value)) return ctx.reply("⚠️ نام معتبر وارد کن.");
    flow.bankFirst = value; flow.stage = "bank_last"; shopFlows.set(uid,flow);
    return ctx.reply("ممنون 🌷 حالا نام خانوادگی صاحب کارت رو دقیقاً مطابق کارت بانکی وارد کن:");
  }
  if (flow.kind === "فروش TON" && flow.stage === "bank_last") {
    if (value.length < 2 || value.length > 60 || /\d/.test(value)) return ctx.reply("⚠️ نام خانوادگی معتبر وارد کن.");
    flow.bankLast = value; flow.stage = "bank_card"; shopFlows.set(uid,flow);
    return ctx.reply("💳 حالا شماره کارت ۱۶ رقمی به نام خودت رو وارد کن. می‌تونی با فاصله یا بدون فاصله بفرستی.\n\n🔐 نکته امنیتی مهم: فقط شماره کارت لازمه؛ رمز کارت، CVV2، تاریخ انقضا و کد پیامکی رو به هیچ‌کس نده.");
  }
  if (flow.kind === "فروش TON" && flow.stage === "bank_card") {
    const card = value.replace(/[\s-]/g, "");
    if (!/^\d{16}$/.test(card)) return ctx.reply("⚠️ شماره کارت باید دقیقاً ۱۶ رقم باشه. دوباره وارد کن.");
    flow.bankCard = card; flow.stage = "settlement_confirm"; shopFlows.set(uid,flow);
    return ctx.reply(`🧾 اطلاعات تسویه\n\n👤 نام: ${flow.bankFirst} ${flow.bankLast}\n💳 شماره کارت: ${card}\n◈ مقدار فروش: ${flow.data["مقدار"]}\n💰 مبلغ تخمینی: ${Number(flow.data._total || 0).toLocaleString("fa-IR")} تومان\n\nبا زدن دکمه زیر، درخواست برای پشتیبانی مالی ارسال می‌شه. تسویه فقط پس از بررسی تراکنش انجام می‌شه.`, Markup.inlineKeyboard([[Markup.button.callback("📨 ارسال برای تسویه", "ton_sell:submit")],[Markup.button.callback("❌ لغو", "shop:cancel")]]));
  }
  if (flow.stage === "stars_amount" && flow.kind === "خرید Telegram Stars") {
    if (!Number.isSafeInteger(num) || num < 50 || num > 1000000) return ctx.reply("⚠️ تعداد معتبر نیست. حداقل خرید ۵۰ استارزه؛ عدد رو دوباره بفرست.");
    const rate = await currentTonToman();
    if (!rate?.rateToman || !rate.tonUsd) return ctx.reply("⚠️ نرخ بازار برای محاسبه استارز در دسترس نیست. کمی بعد امتحان کن.");
    const pricing = starsPriceBreakdown(num, rate);
    const price = pricing.total;
    flow.data = {
      "تعداد استارز": num,
      "ارزش روز استارز": pricing.marketTotal.toLocaleString("fa-IR") + " تومان",
      "هزینه خدمات": pricing.serviceFee.toLocaleString("fa-IR") + " تومان",
      "مبلغ نهایی": price.toLocaleString("fa-IR") + " تومان",
      "زمان محاسبه نرخ": quoteUpdatedLabel(rate),
      _total: price,
      _cost: pricing.marketTotal
    };
    flow.stage = "recipient"; shopFlows.set(uid,flow);
    return ctx.reply(`🧾 جزئیات قیمت سفارش استارزت\n\n⭐ تعداد درخواستی: ${num.toLocaleString("fa-IR")} استارز\n📊 ارزش روز استارزها: ${pricing.marketTotal.toLocaleString("fa-IR")} تومان\n🛍 هزینه خدمات و ثبت سفارش: ${pricing.serviceFee.toLocaleString("fa-IR")} تومان\n💰 مبلغ نهایی: ${price.toLocaleString("fa-IR")} تومان\n\n🕒 زمان محاسبه نرخ: ${quoteUpdatedLabel(rate)}\n📌 هزینه خدمات به‌ازای هر بسته ۵۰تایی محاسبه می‌شه؛ برای همین تعداد بسته‌ها در مبلغ نهایی اثر داره.\n\n📨 حالا یوزرنیم تلگرام شخصی که قراره استارزها رو دریافت کنه بفرست؛ با @ یا بدون @.\nمثلاً: @username\n\nقبل از ثبت نهایی، همه جزئیات سفارش رو دوباره بهت نشون می‌دیم. ❤️`);
  }
  if (flow.stage === "recipient") {
    if (value.length < 3 || value.length > 64) return ctx.reply("⚠️ یوزرنیم معتبر وارد کن؛ مثلاً @username.");
    flow.data["یوزرنیم گیرنده"] = value.startsWith("@") ? value : "@" + value;
    if (String(flow.kind || "").startsWith("Telegram Premium")) {
      flow.stage = "premium_phone"; shopFlows.set(uid,flow);
      return ctx.reply(`📞 حالا شماره تلفنی که برای هماهنگی سفارش پرمیوم بشه باهات تماس گرفت وارد کن.

مثال: 09123456789

🔒 شماره فقط برای پیگیری همین سفارش ثبت و برای مدیریت ارسال می‌شه.`);
    }
    if (String(flow.kind || "").startsWith("خرید گیفت")) {
      flow.stage = "gift_hide_choice"; shopFlows.set(uid,flow);
      return ctx.reply(
        "🎁 تنظیمات ارسال گیفت\n\nمی‌خوای گیفت به‌صورت هاید ارسال بشه؟\n\nدر حالت هاید، نام فرستنده برای گیرنده نمایش داده نمی‌شه.",
        Markup.inlineKeyboard([[
          Markup.button.callback("🕶 بله، هاید ارسال کن", "shop:gift_hide:yes"),
          Markup.button.callback("📨 خیر، عادی ارسال کن", "shop:gift_hide:no")
        ]])
      );
    }
    flow.stage = "coupon"; shopFlows.set(uid,flow);
    return ctx.reply(`🎟 کد تخفیف داری؟ همین‌جا واردش کن.\n\nاگر کد نداری، بنویس «ندارم» تا سفارش بدون تخفیف ادامه پیدا کنه.`);
  }
  if (flow.stage === "premium_phone" && String(flow.kind || "").startsWith("Telegram Premium")) {
    const phone = value
      .replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
      .replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
      .replace(/[\s()-]/g, "");
    let normalizedPhone = phone;
    if (normalizedPhone.startsWith("+98")) normalizedPhone = "0" + normalizedPhone.slice(3);
    else if (normalizedPhone.startsWith("0098")) normalizedPhone = "0" + normalizedPhone.slice(4);
    if (!/^09\d{9}$/.test(normalizedPhone)) {
      return ctx.reply("⚠️ شماره موبایل معتبر وارد کن؛ مثل 09123456789 یا +989123456789.");
    }
    flow.data["شماره تماس"] = normalizedPhone;
    flow.stage = "coupon"; shopFlows.set(uid,flow);
    return ctx.reply(`✅ شماره تماس ثبت شد.

🎟 کد تخفیف داری؟ اگر نداری، بنویس «ندارم» تا خلاصه سفارش رو ببینی.`);
  }
  if (flow.stage === "gift_comment") {
    if (value.length > 180) return ctx.reply("⚠️ کامنت گیفت حداکثر ۱۸۰ کاراکتر می‌تونه باشه. کوتاه‌ترش کن.");
    flow.data["کامنت گیفت"] = value;
    flow.stage = "coupon"; shopFlows.set(uid,flow);
    return ctx.reply("🎟 کد تخفیف داری؟ اگر کد نداری، بنویس «ندارم» تا سفارش ادامه پیدا کنه.");
  }
  if (flow.stage === "coupon") {
    const code = value.toUpperCase();
    if (["ندارم","ندارم.","نه","خیر","بدون کد"].includes(value.toLowerCase())) {
      flow.stage = "confirm"; shopFlows.set(uid,flow);
      return ctx.reply(shopPreview(flow, publicProfile(ctx.from)), shopConfirmKeyboard());
    }
    const coupon = accountData.coupons?.[code];
    if (!coupon || !coupon.active || (coupon.ownerUserId && String(coupon.ownerUserId) !== uid)) return ctx.reply("❌ این کد تخفیف معتبر یا مخصوص حساب تو نیست. کد رو دوباره بفرست یا بنویس «ندارم».");
    if ((accountData.couponUsed?.[code] || []).includes(uid)) return ctx.reply("⚠️ قبلاً از این کد استفاده کردی. کد دیگه‌ای وارد کن یا بنویس «ندارم».");
    if (coupon.maxUses && Number(coupon.used || 0) >= coupon.maxUses) return ctx.reply("⛔ ظرفیت استفاده از این کد تموم شده. کد دیگه‌ای وارد کن یا بنویس «ندارم».");
    const base = Number(flow.data._total || 0);
    if (!Number.isSafeInteger(base) || base <= 0) return ctx.reply("⚠️ این سفارش مبلغ ثابت قابل تخفیف نداره؛ بنویس «ندارم» تا ادامه بدیم.");
    const discount = Math.min(base, coupon.percent ? Math.floor(base * (Number(coupon.amount) || 0) / 100) : (Number(coupon.amount) || 0));
    flow.coupon = {code, discount};
    flow.data["کد تخفیف"] = code;
    flow.data["مبلغ تخفیف"] = discount.toLocaleString("fa-IR") + " تومان";
    flow.data["_total"] = base - discount;
    flow.stage = "confirm"; shopFlows.set(uid,flow);
    return ctx.reply(`🎉 کد تخفیف اعمال شد!

🎟 کد: ${code}
💸 تخفیف: ${discount.toLocaleString("fa-IR")} تومان
💰 مبلغ نهایی: ${(base-discount).toLocaleString("fa-IR")} تومان

${shopPreview(flow, publicProfile(ctx.from))}`, shopConfirmKeyboard());
  }
  return next();
});

bot.on("text", async (ctx, next) => {
  if (!supportWaiting.has(ctx.from.id)) return next();
  const messageText = ctx.message.text || "";
  if (messageText.startsWith("/")) return next();
  supportWaiting.delete(ctx.from.id);
  const username = ctx.from.username ? "@" + ctx.from.username : "بدون یوزرنیم";
  const adminMessage =
    `☎️ پیام جدید پشتیبانی Spider Man\n\n` +
    `👤 ${ctx.from.first_name || ""} ${ctx.from.last_name || ""}\n` +
    `🆔 ${username}\n` +
    `🔢 Telegram ID: ${ctx.from.id}\n\n` +
    `💬 پیام:\n${messageText}`;
  try {
    await bot.telegram.sendMessage(ADMIN_CHAT_ID, adminMessage);
    await ctx.reply("✅ پیامت با موفقیت برای پشتیبانی ارسال شد. پاسخ از همین ربات برات فرستاده می‌شه.", MAIN_MENU);
  } catch (err) {
    console.error("Support forwarding failed:", err.message);
    await ctx.reply("⚠️ ارسال پیام انجام نشد. کمی بعد دوباره تلاش کن.", MAIN_MENU);
  }
});

bot.action("approve", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  await ctx.answerCbQuery("این دکمه قدیمی است؛ سفارش جدید را با دکمه اختصاصی خودش مدیریت کن.");
});
bot.action("reject", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  await ctx.answerCbQuery("این دکمه قدیمی است؛ سفارش جدید را با دکمه اختصاصی خودش مدیریت کن.");
});


// ---------- Admin tools: direct message + statistics ----------
function isSpiderAdmin(ctx) {
  return String(ctx.from?.id || "") === String(ADMIN_CHAT_ID || "");
}
function completedAtOf(order) {
  const history = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  const event = [...history].reverse().find(x => x.status === "completed");
  return Number(event?.at || order.updatedAt || order.createdAt || 0);
}
function buildAdminStatsText() {
  const dayStart = iranDayStart();
  const completed = orders.filter(o => o.status === "completed");
  const todayCompleted = completed.filter(o => completedAtOf(o) >= dayStart);
  const todayOrders = orders.filter(o => Number(o.createdAt || 0) >= dayStart);
  const sum = list => list.reduce((n, o) => n + Math.max(0, Number(o.total || 0)), 0);
  const services = new Map();
  for (const order of completed) {
    const key = String(order.type || order.details?.["نوع سفارش"] || "سایر خدمات").trim().slice(0, 60);
    const row = services.get(key) || { count: 0, total: 0 };
    row.count += 1;
    row.total += Math.max(0, Number(order.total || 0));
    services.set(key, row);
  }
  const users = new Set([
    ...Object.keys(accountData.profiles || {}),
    ...Object.keys(accountData.phones || {}),
    ...(Array.isArray(accountData.broadcastUsers) ? accountData.broadcastUsers.map(String) : []),
    ...orders.map(o => String(o.userId || "")).filter(Boolean)
  ]);
  const serviceLines = [...services.entries()]
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 12)
    .map(([name, row]) => `• ${name}: ${row.count.toLocaleString("fa-IR")} سفارش | ${row.total.toLocaleString("fa-IR")} تومان`);
  const pending = orders.filter(o => !["completed", "rejected"].includes(o.status)).length;
  const rejected = orders.filter(o => o.status === "rejected").length;
  return `📊 پنل آمار Spider man\n` +
    `📅 تاریخ: ${new Date().toLocaleDateString("fa-IR", { timeZone: "Asia/Tehran" })}\n\n` +
    `💰 فروش تکمیل‌شده امروز: ${sum(todayCompleted).toLocaleString("fa-IR")} تومان\n` +
    `✅ سفارش تکمیل‌شده امروز: ${todayCompleted.length.toLocaleString("fa-IR")}\n` +
    `🆕 سفارش ثبت‌شده امروز: ${todayOrders.length.toLocaleString("fa-IR")}\n\n` +
    `📦 آمار خدمات (سفارش‌های تکمیل‌شده کل):\n${serviceLines.length ? serviceLines.join("\n") : "هنوز سفارش تکمیل‌شده‌ای ثبت نشده."}\n\n` +
    `📈 آمار کلی:\n` +
    `• فروش کل تکمیل‌شده: ${sum(completed).toLocaleString("fa-IR")} تومان\n` +
    `• کل سفارش‌ها: ${orders.length.toLocaleString("fa-IR")}\n` +
    `• در انتظار بررسی: ${pending.toLocaleString("fa-IR")}\n` +
    `• ردشده: ${rejected.toLocaleString("fa-IR")}\n` +
    `• کاربران شناخته‌شده: ${users.size.toLocaleString("fa-IR")}`;
}
function adminStatsKeyboard() {
  return Markup.inlineKeyboard([[Markup.button.callback("🔄 به‌روزرسانی آمار", "adminstats:refresh")]]);
}
bot.command("sendmsg", async ctx => {
  if (!isSpiderAdmin(ctx)) return ctx.reply("⛔ این دستور فقط برای مدیر فعاله.");
  const raw = String(ctx.message?.text || "").trim();
  const match = raw.match(/^\/sendmsg(?:@\w+)?\s+(\d{5,20})\s+([\s\S]+)$/);
  if (!match) return ctx.reply("فرمت دستور:\n/sendmsg آیدی_عددی متن پیام\n\nمثال:\n/sendmsg 123456789 سلام، سفارش شما بررسی شد.");
  const [, targetId, message] = match;
  try {
    await bot.telegram.sendMessage(targetId, message);
    return ctx.reply(`✅ پیام با موفقیت برای کاربر ${targetId} ارسال شد.`);
  } catch (error) {
    console.error("Admin direct message failed:", error.message);
    return ctx.reply(`⚠️ ارسال پیام به ${targetId} انجام نشد.\nممکنه کاربر بات رو شروع نکرده باشه یا دریافت پیام رو مسدود کرده باشه.`);
  }
});
bot.command("stats", async ctx => {
  if (!isSpiderAdmin(ctx)) return ctx.reply("⛔ این پنل فقط برای مدیر فعاله.");
  return ctx.reply(buildAdminStatsText(), adminStatsKeyboard());
});
bot.action("adminstats:refresh", async ctx => {
  if (!isSpiderAdmin(ctx)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  await ctx.answerCbQuery("آمار به‌روز شد");
  return ctx.editMessageText(buildAdminStatsText(), adminStatsKeyboard()).catch(() => {});
});
// ---------- End admin tools ----------

bot.catch((err) => console.error("Bot error:", err));

const PORT = Number(process.env.PORT) || 8080;
async function start() {
  if (!process.env.BOT_TOKEN || !ADMIN_CHAT_ID || !API_SECRET) {
    throw new Error("Missing environment variables");
  }
  // دکمه اختصاصی Open کنار کادر پیام تلگرام برای باز کردن فروشگاه
  try {
    await bot.telegram.setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: "Open",
        web_app: { url: SITE_URL }
      }
    });
    console.log("Telegram Open menu button configured.");
  } catch (error) {
    console.error("Could not configure Telegram Open menu button:", error.message);
  }
  await loadCustomEmojiPacks();
  app.listen(PORT, "0.0.0.0", () => console.log(`Server running on port ${PORT}`));
  await bot.launch();
}
start().catch((err) => { console.error(err); process.exit(1); });
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
