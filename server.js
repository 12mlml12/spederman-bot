const express = require("express");
const { Telegraf, Markup } = require("telegraf");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json({ limit: "7mb" }));

const SITE_ORIGIN = "https://12mlml12.github.io";
const bot = new Telegraf(process.env.BOT_TOKEN);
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

// TON sale payout requests (persisted across restarts)
const PAYOUT_FILE = path.join(process.cwd(), "spider-ton-payouts.json");
let tonPayouts = [];
try { if (fs.existsSync(PAYOUT_FILE)) { const savedPayouts = JSON.parse(fs.readFileSync(PAYOUT_FILE, "utf8")); if (Array.isArray(savedPayouts)) tonPayouts = savedPayouts; } } catch (e) { console.error("Could not read TON payout requests:", e.message); }
function saveTonPayouts() { const tmp = PAYOUT_FILE + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(tonPayouts, null, 2), "utf8"); fs.renameSync(tmp, PAYOUT_FILE); }
function tonPayoutAdminKeyboard(id) { return Markup.inlineKeyboard([[Markup.button.callback("✅ تأیید تسویه", `tonpayout:paid:${id}`), Markup.button.callback("❌ رد درخواست", `tonpayout:rejected:${id}`)]]); }

const EXTRA_FILE = path.join(process.cwd(), "spider-account-data.json");
let accountData = { balances: {}, topups: [], comments: [], ledger: [], support: [], registrationChallenges: {}, loginTickets: {}, phones: {}, profiles: {}, verified: {}, kycRequests: {} };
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
      kycRequests: saved.kycRequests && typeof saved.kycRequests === "object" ? saved.kycRequests : {}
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
    try {
      const direct = await tabdealTicker("TONIRT");
      rateToman = Math.round(direct.price);
      source = "Tabdeal TON/IRT";
      marketHost = direct.host;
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
    const quote = { rateToman, tonUsd, usdtToman, updatedAt: Date.now(), stale: false, source, exchange: "Tabdeal", marketHost };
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

// Account balance, top-ups and moderated public comments.
app.get("/api/account/summary", requireUser, (req, res) => {
  const id = String(req.telegramUser.id);
  res.json({
    success: true, balance: Number(accountData.balances[id] || 0),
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

app.get("/api/my-orders", requireUser, (req, res) => {
  const mine = orders.filter(o => String(o.userId) === String(req.telegramUser.id))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(({ id, type, details, items, total, status, paymentMethod, paymentStatus, statusHistory, createdAt, updatedAt }) =>
      ({ id, type, details, items, total, status, paymentMethod, paymentStatus, statusHistory, createdAt, updatedAt }));
  res.json({ success: true, orders: mine });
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

bot.action(/^tonpayout:(paid|rejected):([A-Za-z0-9]+)$/, async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("⛔ فقط مدیر دسترسی دارد.");
  const status = ctx.match[1], id = ctx.match[2], item = tonPayouts.find(x => x.id === id);
  if (!item) return ctx.answerCbQuery("درخواست پیدا نشد.");
  if (item.status !== "pending") return ctx.answerCbQuery("این درخواست قبلاً بررسی شده است.");
  item.status = status; item.reviewedAt = Date.now(); item.reviewedBy = String(ctx.from.id); saveTonPayouts();
  await ctx.answerCbQuery(status === "paid" ? "تسویه تأیید شد" : "درخواست رد شد");
  try { await ctx.editMessageReplyMarkup({ inline_keyboard: [] }); } catch (_) {}
  const msg = status === "paid"
    ? `✅ تسویه فروش TON شما انجام شد.\n\n💰 مبلغ ${Number(item.amountToman).toLocaleString("fa-IR")} تومان به حساب بانکی ثبت‌شده شما واریز شد.\n🧾 کد پیگیری: ${item.id}\n\nممنون از اعتمادت به Spider man 🕷`
    : `⚠️ درخواست تسویه TON شما (${item.id}) تأیید نشد. برای پیگیری با پشتیبانی تماس بگیر.`;
  try { await bot.telegram.sendMessage(item.userId, msg); } catch (e) { console.error("TON payout customer notification failed:", e.message); }
  await ctx.reply(status === "paid" ? `✅ تسویه ${id} تأیید شد.` : `❌ درخواست ${id} رد شد.`);
});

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
  saveOrders();
  await ctx.answerCbQuery(status === "completed" ? "🎉 سفارش تکمیل شد" : "سفارش رد شد");
  try { await ctx.editMessageReplyMarkup(orderKeyboard(id, status).reply_markup); } catch (_) {}
  const isRefunded = status === "rejected" && order.paymentStatus === "refunded";
  const customerMessage = status === "completed"
    ? `🎉 خبر خوب! سفارش ${id} با موفقیت تکمیل شد.\n\nممنون که Spider man رو انتخاب کردی ❤️`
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
  [Markup.button.callback("💎 خرید پریمیوم", "menu:premium"), Markup.button.callback("👛 باز کردن ولت TON", "menu:open_wallet")],
  [Markup.button.callback("📦 پیگیری سفارش", "menu:orders"), Markup.button.callback("💳 افزایش موجودی", "menu:topup")],
  [Markup.button.callback("👤 حساب کاربری", "menu:account"), Markup.button.callback("☎️ پشتیبانی", "menu:support")]
]);

// منوی اصلی و صفحه‌های انتخابی در همان پیام ویرایش می‌شوند؛ پیام تازه فقط در صورت نبود پیام قابل ویرایش ساخته می‌شود.
async function renderMenu(ctx, message, keyboard = MAIN_MENU) {
  try {
    if (ctx.callbackQuery?.message) return await ctx.editMessageText(message, keyboard);
  } catch (error) {
    if (!String(error.description || error.message || "").includes("message is not modified")) {
      console.error("Menu edit failed:", error.message);
    }
  }
  return ctx.reply(message, keyboard);
}
async function showMainMenu(ctx, greeting) {
  return renderMenu(ctx, greeting || `🕷 منوی اصلی Spider man\n\nسلام ${ctx.from.first_name || "دوست من"}! از کدوم بخش شروع کنیم؟ ✨`, MAIN_MENU);
}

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
    return renderMenu(ctx,
      "👋 برای ساخت حساب Spider man فقط یک قدم مونده!\n\n📱 برای ارسال شماره متصل به تلگرامت، از دکمه زیر استفاده کن.\n\n🔒 شماره فقط با تأیید خودت دریافت می‌شه.",
      Markup.inlineKeyboard([[Markup.button.callback("📲 راهنمای ثبت‌نام", "menu:phone_help")], [Markup.button.callback("↩️ منوی اصلی", "menu:home")]])
    );
  }
  const profile = accountData.profiles[uid] || publicProfile(ctx.from);
  accountData.profiles[uid] = profile;
  const loginUrl = issueAccountLoginTicket(profile);
  const verified = Boolean(accountData.verified[uid]);
  return renderMenu(ctx, accountSummaryText(uid), Markup.inlineKeyboard([
    [Markup.button.url("🌐 ورود به حساب سایت", loginUrl)],
    [Markup.button.callback("💳 افزایش موجودی", "wallet_topup")],
    [Markup.button.callback(verified ? "🏦 اطلاعات کارت‌به‌کارت" : "🔐 احراز هویت برای افزایش سقف", verified ? "card_info" : "customer_kyc")]
  ]));
}

bot.start(async (ctx) => {
  const payload = String(ctx.startPayload || "");
  if (payload.startsWith("reg_")) {
    // Backward-compatible completion for older, unexpired website registration links.
    const challenge = payload.slice(4);
    const record = accountData.registrationChallenges[challenge];
    if (!record || record.expiresAt < Date.now()) return ctx.reply("این لینک دیگه معتبر نیست. از منوی حساب کاربری دوباره شروع کن. 🕷", MAIN_MENU);
    accountData.registrationChallenges[challenge].telegramId = String(ctx.from.id);
    saveAccountData(); awaitingPhone.add(String(ctx.from.id));
    return ctx.reply("📱 برای ساخت حساب، شماره متصل به همین تلگرام رو با دکمه زیر ارسال کن.", Markup.keyboard([[Markup.button.contactRequest("📲 ارسال شماره تلفن من")], ["↩️ بازگشت به منو"]]).resize().oneTime());
  }
  if (payload === "account") return showAccountMenu(ctx);
  return showMainMenu(ctx, `🕷 سلام ${ctx.from.first_name || "دوست من"}! به Spider man خوش اومدی.\n\nاینجا می‌تونی خدمات TON، استارز، گیفت و پرمیوم رو ببینی، سفارش ثبت کنی و حسابت رو مدیریت کنی. ✨\n\nاز دکمه‌های شیشه‌ای زیر انتخاب کن؛ همه‌چیز همین‌جا و مرتب نمایش داده می‌شه. ❤️`);
});

bot.action("menu:account", async (ctx) => { await ctx.answerCbQuery(); return showAccountMenu(ctx); });
bot.action("menu:home", async (ctx) => { await ctx.answerCbQuery(); return showMainMenu(ctx); });

bot.action("menu:phone_help", async (ctx) => { await ctx.answerCbQuery(); return renderMenu(ctx, "📱 برای ثبت شماره، لطفاً از گفت‌وگوی خصوصی ربات استفاده کن و دستور /start رو بزن. سپس مراحل ثبت‌نام رو ادامه بده.", Markup.inlineKeyboard([[Markup.button.callback("↩️ بازگشت به حساب", "menu:account")], [Markup.button.callback("🏠 منوی اصلی", "menu:home")]])); });
bot.action("menu:topup", async (ctx) => { await ctx.answerCbQuery(); return renderMenu(ctx, "💳 برای افزایش موجودی، روش پرداخت رو انتخاب کن:", topupMethodKeyboard()); });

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
  return `🏦 اطلاعات کارت‌به‌کارت Spider man\n\nبانک: ایران‌زمین\nشماره کارت: 5057 8519 4097 3560\nبه نام: ماهان معینی‌فرد\n\n📌 سقف روزانه کارت‌به‌کارت حساب شما: ${limit.toLocaleString("fa-IR")} تومان\n${verified ? "✅ احراز هویت تأیید شده؛ سقف افزایش‌یافته برای حساب شما فعاله." : "🔐 برای افزایش سقف کارت‌به‌کارت، احراز هویت حساب کاربری لازمه."}\n\n⚠️ فقط به همین شماره کارت واریز کن. قبل از پرداخت، نام صاحب کارت رو بررسی کن. بعد از واریز، تصویر واضح رسید رو همین‌جا ارسال کن. شارژ موجودی فقط پس از بررسی و تأیید مدیریت انجام می‌شه.`;
}

const topupFlows = new Map();
function topupMethodKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("💳 کارت‌به‌کارت", "wallet_card")],
    [Markup.button.callback("◈ شارژ با TON", "wallet_ton")],
    [Markup.button.callback("🔐 احراز هویت / افزایش سقف", "customer_kyc")]
  ]);
}
bot.hears("💳 افزایش موجودی", async (ctx) => {
  const uid = String(ctx.from.id);
  if (!accountData.phones[uid]) {
    awaitingPhone.add(uid);
    return ctx.reply("📱 برای افزایش موجودی، اول باید حساب کاربری‌ات رو با شماره متصل به همین تلگرام ثبت‌نام کنی.\n\nدکمه زیر رو بزن تا ثبت‌نام انجام بشه.", Markup.keyboard([[Markup.button.contactRequest("📲 ثبت‌نام با شماره تلفن من")], ["↩️ بازگشت به منو"]]).resize().oneTime());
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
  return ctx.reply("◈ افزایش موجودی با TON\n\nمقدار TON واریزشده رو وارد کن (مثلاً 2.5). بعد از اون TX Hash رو می‌پرسم.\n⚠️ شبکه و آدرس مقصد رو قبل از انتقال با پشتیبانی هماهنگ کن؛ فقط انتقال‌های قابل بررسی تأیید می‌شن.\nبرای لغو /cancel رو بزن.");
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
  await ctx.reply(
    `🎉 حسابت با موفقیت ساخته شد!\n\n${accountSummaryText(uid)}\n\nحالا می‌تونی با خیال راحت وارد سایت بشی. 🕷`,
    Markup.inlineKeyboard([
      [Markup.button.url("🌐 ورود به حساب سایت", loginUrl)],
      [Markup.button.callback("🔐 احراز هویت مشتری", "customer_kyc")]
    ])
  );
  await ctx.reply("برای دفعات بعد هم کافیه از منوی ربات «حساب کاربری» رو انتخاب کنی. ❤️", MAIN_MENU);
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
  if (order.userId) {
    try { await bot.telegram.sendMessage(order.userId, `🎉 خبر خوب! سفارش ${id} با موفقیت تکمیل شد.\n\nممنون که Spider man رو انتخاب کردی ❤️`); }
    catch (error) { console.warn("Complete command notification failed:", error.message); }
  }
  return ctx.reply(`✅ سفارش ${id} تکمیل شد.`);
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

bot.command("menu", (ctx) => showMainMenu(ctx));
bot.command("help", (ctx) => ctx.reply(
  "🕷 راهنمای کوچولوی Spider man\n\n🛒 برای خرید یا فروش، گزینه موردنظرت رو انتخاب کن.\n👤 برای دیدن موجودی و ورود به سایت، «حساب کاربری» رو بزن.\n📦 برای پیگیری سفارش‌هات از «پیگیری سفارش» استفاده کن.\n☎️ هرجا به کمک نیاز داشتی، پشتیبانی کنارت هست. ❤️",
  MAIN_MENU
));

const shopFlows = new Map();
const SHOP_GIFTS = [
  { key:"teddy", title:"گیفت تدی", stars:15, price:73000 },
  { key:"rose", title:"گیفت رز", stars:25, price:130000 },
  { key:"giftbox", title:"گیفت جعبه هدیه", stars:25, price:130000 },
  { key:"cake", title:"گیفت کیک", stars:50, price:255000 },
  { key:"diamond", title:"گیفت الماس", stars:100, price:485000 },
  { key:"trophy", title:"گیفت جام", stars:1000, price:null }
];
function startShopFlow(ctx, kind, stage, data = {}) {
  const uid = String(ctx.from.id);
  topupFlows.delete(uid);
  supportWaiting.delete(ctx.from.id);
  shopFlows.set(uid, { kind, stage, data, startedAt:Date.now() });
}
function shopConfirmKeyboard() {
  return Markup.inlineKeyboard([[Markup.button.callback("✅ ثبت سفارش", "shop:confirm"), Markup.button.callback("لغو", "shop:cancel")]]);
}
function shopPreview(flow, profile) {
  const d = flow.data;
  const lines = Object.entries(d).filter(([k]) => k !== "_total").map(([k,v]) => `• ${k}: ${v}`).join("\n");
  return `🧾 پیش‌نمایش سفارش\n\n👤 ${[profile.first_name,profile.last_name].filter(Boolean).join(" ") || "کاربر"}\n🆔 ${profile.id}\n🔗 ${profile.username ? "@"+profile.username : "بدون یوزرنیم"}\n\n${lines}\n\nاگه اطلاعات درسته، ثبت سفارش رو بزن. ❤️`;
}
async function createBotShopOrder(ctx, flow) {
  const profile = publicProfile(ctx.from), uid = String(profile.id);
  const id = "SP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
  const now = Date.now(), details = { ...flow.data, "ثبت از": "ربات تلگرام" };
  const total = Number(flow.data._total || 0);
  delete details._total;
  // Only fixed-price purchases debit the wallet. Selling TON and quote-required orders do not.
  const isPurchase = String(flow.kind || "").startsWith("خرید");
  const shouldDebit = isPurchase && Number.isSafeInteger(total) && total > 0;
  const balance = Number(accountData.balances[uid] || 0);
  if (shouldDebit && balance < total) {
    const err = new Error(`موجودی ناکافی است. موجودی فعلی: ${balance.toLocaleString("fa-IR")} تومان؛ مبلغ سفارش: ${total.toLocaleString("fa-IR")} تومان.`);
    err.code = "INSUFFICIENT_BALANCE";
    throw err;
  }
  const order = { id, userId:uid, profile, type:flow.kind, details, total:total > 0 ? total : null,
    paymentMethod:shouldDebit ? "balance" : null, paymentStatus:shouldDebit ? "paid" : (total > 0 ? "awaiting_payment" : "quote_required"),
    status:"pending", createdAt:now, updatedAt:now, statusHistory:[{status:"pending",at:now}] };
  if (shouldDebit) {
    accountData.balances[uid] = balance - total;
    accountData.ledger.push({id:"LD"+id,userId:uid,type:"purchase",amount:-total,orderId:id,description:`پرداخت ${flow.kind} از موجودی کیف پول`,createdAt:now});
  }
  orders.push(order);
  try { if (shouldDebit) saveAccountData(); saveOrders(); }
  catch (persistError) {
    orders.pop();
    if (shouldDebit) { accountData.balances[uid] = balance; accountData.ledger.pop(); }
    throw persistError;
  }
  const detailLines = Object.entries(details).map(([k,v]) => `• ${k}: ${v}`).join("\n");
  const message = `🕷 سفارش جدید Spider man\n🧾 کد: ${id}\n👤 نام: ${[profile.first_name,profile.last_name].filter(Boolean).join(" ") || "ثبت نشده"}\n🆔 آیدی عددی: ${profile.id}\n🔗 یوزرنیم: ${profile.username ? "@"+profile.username : "ندارد"}\n🕒 زمان ثبت: ${new Date(now).toLocaleString("fa-IR", {timeZone:"Asia/Tehran"})}\n\n📦 نوع سفارش: ${flow.kind}\n${detailLines}\n\n💰 مبلغ: ${total > 0 ? total.toLocaleString("fa-IR") + " تومان" : "نیازمند استعلام مدیریت"}\n${shouldDebit ? `✅ پرداخت از کیف پول انجام شد\n💳 موجودی باقی‌مانده: ${accountData.balances[uid].toLocaleString("fa-IR")} تومان` : "⏳ وضعیت: در انتظار بررسی"}`;
  try { await bot.telegram.sendMessage(ADMIN_CHAT_ID, message, orderKeyboard(id,"pending")); }
  catch (error) { console.error("Bot shop admin notification failed:", error.message); }
  return { id, balance:accountData.balances[uid] ?? balance, debited:shouldDebit };
}

bot.action("menu:buy_ton", async (ctx) => {
  await ctx.answerCbQuery();
  startShopFlow(ctx,"خرید TON","amount");
  return renderMenu(ctx, "🟢 خرید TON\n\nچه مقدار TON می‌خوای سفارش بدی؟\nمثلاً: 2.5\n\nبرای لغو /cancel رو بزن.");
});
bot.action("menu:sell_ton", async (ctx) => {
  await ctx.answerCbQuery();
  startShopFlow(ctx,"فروش TON","amount");
  return renderMenu(ctx, "🔵 فروش TON\n\nمقدار TON که قصد فروشش رو داری وارد کن.\nپس از انتقال، تراکنش بررسی می‌شه و بعد از تأیید مدیریت، تسویه ریالی انجام می‌شه.\n\nبرای لغو /cancel رو بزن.");
});
bot.action("menu:stars", async (ctx) => {
  await ctx.answerCbQuery();
  startShopFlow(ctx,"خرید Telegram Stars","stars_amount");
  return renderMenu(ctx, "⭐ خرید استارز\n\nچند تا استارز نیاز داری؟\nحداقل سفارش ۵۰ استارزه.\n\nبرای لغو /cancel رو بزن.");
});
bot.action("menu:gifts", async (ctx) => {
  await ctx.answerCbQuery();
  return renderMenu(ctx, "🎁 کدوم گیفت رو می‌خوای؟", Markup.inlineKeyboard([...SHOP_GIFTS.map(g => [Markup.button.callback(`${g.title} · ${g.stars}⭐`, `shop:gift:${g.key}`)]), [Markup.button.callback("↩️ منوی اصلی", "menu:home")]]));
});
bot.action("menu:premium", async (ctx) => {
  await ctx.answerCbQuery();
  return renderMenu(ctx, "💎 انتخاب مدت پرمیوم\n\nفعلاً پرمیوم یک‌ماهه غیرفعاله؛ کدوم پلن رو می‌خوای؟", Markup.inlineKeyboard([
    [Markup.button.callback("۳ ماهه · گیفت", "shop:premium:3")],
    [Markup.button.callback("۶ ماهه · گیفت", "shop:premium:6")],
    [Markup.button.callback("۱۲ ماهه · گیفت", "shop:premium:12")],
    [Markup.button.callback("↩️ منوی اصلی", "menu:home")]
  ]));
});
bot.action("menu:open_wallet", async (ctx) => {
  await ctx.answerCbQuery();
  const rate = await currentTonToman();
  if (!rate?.rateToman) return renderMenu(ctx, "⚠️ نرخ بازار فعلاً در دسترس نیست. کمی بعد دوباره امتحان کن.");
  const price = Math.round(rate.rateToman * 0.1 + 20000);
  startShopFlow(ctx,"درخواست باز کردن ولت TON","recipient",{"سرویس":"باز کردن ولت TON · شامل ۰٫۱ TON","مبلغ محاسبه‌شده":price.toLocaleString("fa-IR")+" تومان","_total":price});
  return renderMenu(ctx, `👛 درخواست باز کردن ولت TON\n💰 هزینه تقریبی: ${price.toLocaleString("fa-IR")} تومان\n\nیوزرنیم تلگرام یا آدرس ولتی که می‌خوای براش راهنمایی دریافت کنی رو بفرست.`);
});

bot.action(/^shop:gift:(teddy|rose|giftbox|cake|diamond|trophy)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const gift = SHOP_GIFTS.find(g => g.key === ctx.match[1]);
  const rate = gift.price ? null : await currentTonToman();
  if (!gift.price && (!rate?.rateToman || !rate?.tonUsd)) return ctx.reply("⚠️ نرخ بازار فعلاً در دسترس نیست. کمی بعد دوباره امتحان کن.");
  const price = gift.price || Math.round(1000 * rate.rateToman * (0.015 / rate.tonUsd) + 20 * 20000);
  startShopFlow(ctx,`خرید ${gift.title}`,"recipient",{"گیفت":gift.title,"تعداد ستاره":gift.stars,"مبلغ":price.toLocaleString("fa-IR")+" تومان","_total":price});
  return ctx.reply(`🎁 ${gift.title} انتخاب شد.\n💰 مبلغ: ${price.toLocaleString("fa-IR")} تومان\n\nحالا یوزرنیم تلگرام گیرنده رو بفرست (با @ یا بدون @).`);
});
bot.action(/^shop:premium:(3|6|12)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const months = ctx.match[1];
  startShopFlow(ctx,`Telegram Premium ${months} ماهه (گیفت)`,"recipient",{"مدت":months+" ماه","روش تحویل":"گیفت","مبلغ":"استعلام از مدیریت","_total":0});
  return ctx.reply("💎 یوزرنیم تلگرام گیرنده پرمیوم رو بفرست (با @ یا بدون @). قیمت نهایی بعد از استعلام مدیریت اعلام می‌شه.");
});
bot.action("tonsale:transferred", async (ctx) => {
  const uid = String(ctx.from.id), flow = shopFlows.get(uid);
  if (!flow || flow.kind !== "فروش TON" || flow.stage !== "await_transfer") return ctx.answerCbQuery("درخواست فعالی پیدا نشد.");
  await ctx.answerCbQuery(); flow.stage = "txhash"; shopFlows.set(uid, flow);
  return ctx.reply("🔎 برای بررسی انتقال، TX Hash تراکنش رو از Tonkeeper کپی و اینجا ارسال کن. صرف زدن دکمه به معنی تأیید دریافت TON نیست.");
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
  } catch (error) { console.error("Bot order creation failed:",error.message); return ctx.reply(error.code === "INSUFFICIENT_BALANCE" ? `❌ ${error.message}\n\nبرای ادامه، اول کیف پولت رو شارژ کن.` : "⚠️ ثبت سفارش انجام نشد. کمی بعد دوباره تلاش کن."); }
});

bot.action("menu:orders", async (ctx) => {
  await ctx.answerCbQuery();
  const mine = orders
    .filter(o => String(o.userId) === String(ctx.from.id))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 10);
  if (!mine.length) {
    return renderMenu(ctx, 
      "📦 هنوز سفارشی که به همین حساب تلگرامت متصل باشه پیدا نکردم.\n\nاگر سفارشت رو داخل سایت و با ورود به تلگرام ثبت کردی، کمی بعد دوباره امتحان کن.",
      MAIN_MENU
    );
  }
  const statusNames = { pending: "⏳ در انتظار بررسی", processing: "⏳ در انتظار بررسی", shipped: "⏳ در انتظار بررسی", completed: "✅ دریافت شد", rejected: "❌ رد شد / در صورت پرداخت از کیف پول، وجه برگشت داده شد" };
  const lines = mine.map(o =>
    `🧾 ${o.id}\n📌 ${statusNames[o.status] || o.status}\n🛍 ${o.type || "سفارش"}`
  );
  return renderMenu(ctx, `📦 آخرین سفارش‌های تو:\n\n${lines.join("\n\n")}\n\nبرای جزئیات بیشتر، بخش حساب کاربری سایت رو ببین.`, MAIN_MENU);
});

bot.action("menu:support", async (ctx) => {
  await ctx.answerCbQuery();
  supportWaiting.add(ctx.from.id);
  await renderMenu(ctx,
    "☎️ پشتیبانی Spider Man\n\nپیامت رو در یک پیام بفرست؛ درخواستت مستقیم برای پشتیبانی ارسال می‌شه. لطفاً اطلاعات حساس مثل رمز عبور یا کد ورودت رو ارسال نکن.\n\nبرای لغو، /cancel رو بزن.",
    Markup.inlineKeyboard([[Markup.button.callback("↩️ منوی اصلی", "menu:home")]])
  );
});

bot.command("cancel", (ctx) => {
  supportWaiting.delete(ctx.from.id);
  topupFlows.delete(String(ctx.from.id));
  shopFlows.delete(String(ctx.from.id));
  return ctx.reply("درخواست لغو شد. هر وقت خواستی از منوی اصلی شروع کن. 🕷", MAIN_MENU);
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
    if (!rate?.rateToman) return ctx.reply("⚠️ نرخ TON فعلاً در دسترس نیست. چند لحظه بعد دوباره تلاش کن.");
    flow.amountTon = amountTon; flow.rateToman = rate.rateToman; flow.amountToman = Math.round(amountTon * rate.rateToman); flow.stage = "tx"; topupFlows.set(uid, flow);
    return ctx.reply(`◈ مقدار: ${amountTon} TON\n💱 نرخ محاسبه: ${rate.rateToman.toLocaleString("fa-IR")} تومان\n💰 ارزش تقریبی شارژ: ${flow.amountToman.toLocaleString("fa-IR")} تومان\n\nحالا TX Hash تراکنش رو ارسال کن.`);
  }
  if (flow.stage === "tx" && flow.method === "ton") {
    if (value.length < 20 || value.length > 180) return ctx.reply("⚠️ TX Hash معتبر به نظر نمی‌رسه؛ مقدار کامل شناسه تراکنش رو بفرست.");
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
    if (flow.kind === "خرید TON") { flow.stage = "wallet"; shopFlows.set(uid,flow); return ctx.reply(`🟢 مقدار: ${num} TON\n💰 مبلغ تقریبی: ${total.toLocaleString("fa-IR")} تومان\n\nآدرس ولتی که می‌خوای TON بهش ارسال بشه رو بفرست.`); }
    flow.stage = "await_transfer"; flow.data.amountTon = num; flow.data.amountToman = total; shopFlows.set(uid,flow);
    const nanotons = BigInt(Math.round(num * 1e9)).toString();
    const destination = "UQDQG-rUGwVznDM4vQkOiyO-wd5pHC6lQtQK8cOGhckQgdRe";
    const memo = encodeURIComponent(`SpiderMan TON sale ${uid}`);
    const tonkeeperUrl = `https://app.tonkeeper.com/transfer/${destination}?amount=${nanotons}&text=${memo}`;
    return ctx.reply(`🔵 فروش ${num} TON\n💰 مبلغ تخمینی تسویه: ${total.toLocaleString("fa-IR")} تومان\n\nبا زدن دکمه زیر Tonkeeper باز می‌شه و مبلغ و آدرس مقصد از قبل وارد شده. قبل از تأیید، آدرس و مبلغ رو خودت در کیف پول بررسی کن.`, Markup.inlineKeyboard([[Markup.button.url("💎 انتقال خودکار با Tonkeeper", tonkeeperUrl)], [Markup.button.callback("✅ انتقال دادم", "tonsale:transferred")], [Markup.button.callback("لغو", "shop:cancel")]]));
  }
  if (flow.stage === "wallet" && flow.kind === "خرید TON") {
    if (value.length < 20 || value.length > 150) return ctx.reply("⚠️ آدرس ولت معتبر به نظر نمی‌رسه؛ آدرس کامل رو دوباره بفرست.");
    flow.data["آدرس ولت دریافت‌کننده"] = value; flow.stage = "memo"; shopFlows.set(uid,flow);
    return ctx.reply("📝 اگر ولتت Memo یا Comment لازم داره، همین‌جا بفرست. اگر لازم نداره، کلمه «ندارد» رو بفرست.");
  }
  if (flow.stage === "memo" && flow.kind === "خرید TON") {
    flow.data["کامنت / Memo"] = value.slice(0,180); flow.stage = "confirm"; shopFlows.set(uid,flow);
    return ctx.reply(shopPreview(flow, publicProfile(ctx.from)), shopConfirmKeyboard());
  }
  if (flow.kind === "فروش TON" && flow.stage === "txhash") {
    if (value.length < 30 || value.length > 180 || !/^[A-Za-z0-9_-]+$/.test(value)) return ctx.reply("⚠️ TX Hash معتبر و کامل رو وارد کن.");
    flow.data["TX Hash"] = value; flow.stage = "bank_name"; shopFlows.set(uid, flow);
    return ctx.reply("👤 نام و نام خانوادگی صاحب کارت رو وارد کن.");
  }
  if (flow.kind === "فروش TON" && flow.stage === "bank_name") {
    if (value.length < 4 || value.length > 80 || /\d/.test(value)) return ctx.reply("⚠️ نام و نام خانوادگی رو به‌صورت متنی وارد کن.");
    flow.data["نام و نام خانوادگی صاحب کارت"] = value; flow.stage = "bank_card"; shopFlows.set(uid, flow);
    return ctx.reply("💳 شماره کارت ۱۶ رقمی رو بدون فاصله وارد کن.");
  }
  if (flow.kind === "فروش TON" && flow.stage === "bank_card") {
    const card = value.replace(/[\s-]/g, "");
    if (!/^\d{16}$/.test(card)) return ctx.reply("⚠️ شماره کارت باید ۱۶ رقم باشه. دوباره وارد کن.");
    const id = "TP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
    const item = { id, userId: ctx.from.id, profile: publicProfile(ctx.from), amountTon: Number(flow.data.amountTon), amountToman: Number(flow.data.amountToman), txHash: flow.data["TX Hash"], cardholder: flow.data["نام و نام خانوادگی صاحب کارت"], cardNumber: card, status: "pending", createdAt: Date.now() };
    tonPayouts.push(item);
    try { saveTonPayouts(); } catch (e) { tonPayouts.pop(); console.error("TON payout save failed:", e.message); return ctx.reply("⚠️ ثبت درخواست انجام نشد؛ دوباره تلاش کن."); }
    const adminText = `💎 درخواست تسویه فروش TON\n🧾 کد: ${id}\n👤 مشتری: ${item.profile.first_name} ${item.profile.last_name}\n🆔 Telegram ID: ${item.userId}\n\n◈ مقدار TON: ${item.amountTon}\n💰 مبلغ تخمینی تسویه: ${item.amountToman.toLocaleString("fa-IR")} تومان\n🔎 TX Hash: ${item.txHash}\n\n👤 صاحب کارت: ${item.cardholder}\n💳 شماره کارت: ${item.cardNumber}\n\n⚠️ ابتدا تراکنش را روی شبکه TON بررسی کن؛ سپس تسویه را تأیید کن.`;
    try { await bot.telegram.sendMessage(ADMIN_CHAT_ID, adminText, tonPayoutAdminKeyboard(id)); }
    catch (e) { console.error("TON payout admin notification failed:", e.message); }
    shopFlows.delete(uid);
    return ctx.reply("✅ اطلاعات کارت برای پشتیبانی مالی ارسال شد.\n\nبعد از بررسی TX Hash و تأیید دریافت TON، نتیجه تسویه از همین ربات برات ارسال می‌شه. ❤️", MAIN_MENU);
  }
  if (flow.stage === "tx" && flow.kind === "فروش TON") {
    if (value.length < 20 || value.length > 180) return ctx.reply("⚠️ TX Hash کامل رو وارد کن تا مدیریت بتونه تراکنش رو بررسی کنه.");
    flow.data["TX Hash"] = value; flow.stage = "confirm"; shopFlows.set(uid,flow);
    return ctx.reply(shopPreview(flow, publicProfile(ctx.from)), shopConfirmKeyboard());
  }
  if (flow.stage === "stars_amount" && flow.kind === "خرید Telegram Stars") {
    if (!Number.isSafeInteger(num) || num < 50 || num > 1000000) return ctx.reply("⚠️ تعداد معتبر نیست. حداقل خرید ۵۰ استارزه؛ عدد رو دوباره بفرست.");
    const rate = await currentTonToman();
    if (!rate?.rateToman || !rate.tonUsd) return ctx.reply("⚠️ نرخ بازار برای محاسبه استارز در دسترس نیست. کمی بعد امتحان کن.");
    const price = Math.round(num * rate.rateToman * (0.015 / rate.tonUsd) + Math.ceil(num / 50) * 20000);
    flow.data = { "تعداد استارز": num, "مبلغ محاسبه‌شده": price.toLocaleString("fa-IR") + " تومان", _total: price };
    flow.stage = "recipient"; shopFlows.set(uid,flow);
    return ctx.reply(`⭐ تعداد: ${num}\n💰 مبلغ تقریبی: ${price.toLocaleString("fa-IR")} تومان\n\nیوزرنیم تلگرام گیرنده رو بفرست (با @ یا بدون @).`);
  }
  if (flow.stage === "recipient") {
    if (value.length < 3 || value.length > 64) return ctx.reply("⚠️ یوزرنیم معتبر وارد کن؛ مثلاً @username.");
    flow.data["یوزرنیم گیرنده"] = value.startsWith("@") ? value : "@" + value;
    flow.stage = "confirm"; shopFlows.set(uid,flow);
    return ctx.reply(shopPreview(flow, publicProfile(ctx.from)), shopConfirmKeyboard());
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
  app.listen(PORT, "0.0.0.0", () => console.log(`Server running on port ${PORT}`));
  await bot.launch();
}
start().catch((err) => { console.error(err); process.exit(1); });
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
