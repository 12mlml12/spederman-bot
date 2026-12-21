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
app.post("/api/public-orders", async (req, res) => {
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
    const order = {
      id, userId: null, profile: null, type,
      details: Object.fromEntries(Object.entries(details).slice(0, 15)
        .map(([k, v]) => [String(k).slice(0, 80), String(v).slice(0, 500)])),
      total: null, status: "pending", createdAt: Date.now(), updatedAt: Date.now()
    };
    orders.push(order);
    saveOrders();
    const message = `🕷 سفارش جدید Spider Man\n🧾 کد پیگیری: ${id}\n\n📦 نوع سفارش: ${type}\n\n${lines.join("\n")}`;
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
let accountData = { balances: {}, topups: [], comments: [], ledger: [], support: [], registrationChallenges: {}, loginTickets: {}, phones: {} };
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
      phones: saved.phones && typeof saved.phones === "object" ? saved.phones : {}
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
  } finally {
    clearTimeout(timer);
  }
}

async function currentTonToman(force = false) {
  const now = Date.now();
  if (!force && tonRateCache && now - tonRateCacheAt < 10000) return tonRateCache;

  try {
    // دریافت قیمت جهانی TON و نرخ تتر ایران از دو مسیر؛ در صورت اختلال orderbook از market/stats استفاده می‌شود.
    const tonData = await fetchJsonWithTimeout(
      "https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd",
      12000
    );
    const tonUsd = Number(tonData?.["the-open-network"]?.usd);
    if (!(tonUsd > 0) || !Number.isFinite(tonUsd)) throw new Error("CoinGecko returned an invalid TON/USD price");

    let usdtRial = 0;
    let nobitexSource = "USDTIRT orderbook";
    try {
      const market = await fetchJsonWithTimeout("https://apiv2.nobitex.ir/v3/orderbook/USDTIRT", 12000);
      const bid = Number(market?.bids?.[0]?.[0]);
      const ask = Number(market?.asks?.[0]?.[0]);
      const last = Number(market?.lastTradePrice);
      if (bid > 0 && ask > 0) usdtRial = (bid + ask) / 2;
      else if (last > 0) usdtRial = last;
    } catch (orderbookError) {
      console.warn("Nobitex orderbook unavailable:", orderbookError.message);
    }

    if (!(usdtRial > 0)) {
      const stats = await fetchJsonWithTimeout(
        "https://api.nobitex.ir/market/stats?srcCurrency=usdt&dstCurrency=rls",
        12000
      );
      const item = stats?.stats?.["usdt-rls"];
      const latest = Number(item?.latest);
      const bestBuy = Number(item?.bestBuy);
      const bestSell = Number(item?.bestSell);
      usdtRial = bestBuy > 0 && bestSell > 0 ? (bestBuy + bestSell) / 2 : latest;
      nobitexSource = "USDT market stats";
    }

    if (!(usdtRial > 0) || !Number.isFinite(usdtRial)) throw new Error("Nobitex returned an invalid USDT/IRT price");
    // قیمت USDT در API نوبیتکس ریال است؛ فقط یک‌بار به تومان تبدیل می‌شود.
    const usdtToman = usdtRial / 10;
    const rateToman = Math.round(tonUsd * usdtToman);
    if (!(rateToman > 0) || !Number.isFinite(rateToman)) throw new Error("Calculated TON/Toman price is invalid");

    const quote = {
      rateToman, tonUsd, usdtToman, updatedAt: Date.now(),
      stale: false, source: `CoinGecko TON/USD + Nobitex ${nobitexSource}`
    };
    tonRateCache = quote;
    tonRateCacheAt = Date.now();
    return quote;
  } catch (error) {
    console.error("TON rate lookup failed:", error.message);
    // فقط برای قطعی کوتاه‌مدت، آخرین نرخ سالم با برچسب stale برگردانده می‌شود.
    if (tonRateCache && now - tonRateCacheAt < 5 * 60 * 1000) {
      return { ...tonRateCache, stale: true };
    }
    return null;
  }
}

app.get("/api/ton-rate", async (req, res) => {
  if (req.headers.origin && req.headers.origin !== SITE_ORIGIN) {
    return res.status(403).json({ error: "Forbidden origin" });
  }
  const quote = await currentTonToman(req.query.refresh === "1");
  if (!quote?.rateToman) {
    return res.status(503).json({ success: false, error: "نرخ TON در دسترس نیست؛ چند لحظه بعد دوباره تلاش کن." });
  }
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.json({ success: true, ...quote, currency: "Toman" });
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

// Registration by explicit Telegram contact sharing. Challenges and login tickets are one-use.
app.post("/api/auth/register/start", (req, res) => {
  if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({ error: "Forbidden origin" });
  const challenge = crypto.randomBytes(18).toString("hex");
  accountData.registrationChallenges[challenge] = { createdAt: Date.now(), expiresAt: Date.now() + 10 * 60 * 1000 };
  saveAccountData();
  res.json({ success: true, botUrl: `https://t.me/spider_mana_bot?start=reg_${challenge}` });
});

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
  res.json({ success: true, comments: accountData.comments.filter(c => c.status === "approved")
    .sort((a,b) => b.createdAt-a.createdAt).slice(0,100)
    .map(c => ({name:c.name,text:c.text,createdAt:c.createdAt})) });
});
app.post("/api/comments", requireUser, async (req, res) => {
  try {
    if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({error:"Forbidden origin"});
    const text = String(req.body?.text || "").trim();
    if (text.length < 3 || text.length > 700) return res.status(400).json({error:"متن نظر باید بین ۳ تا ۷۰۰ کاراکتر باشد."});
    const profile = publicProfile(req.telegramUser);
    const id = "CM" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
    const comment = {id,userId:String(profile.id),name:[profile.first_name,profile.last_name].filter(Boolean).join(" ") || "کاربر",text,status:"pending",createdAt:Date.now()};
    accountData.comments.push(comment); saveAccountData();
    await bot.telegram.sendMessage(ADMIN_CHAT_ID,
      `💬 نظر جدید برای بررسی\n👤 ${comment.name} ${profile.username ? "(@" + profile.username + ")" : ""}\n🆔 ${profile.id}\n\n${text}`,
      adminDecisionKeyboard("comment",id));
    res.json({success:true,id});
  } catch(e) { console.error("Comment submit failed:",e.message); res.status(500).json({error:"ارسال نظر انجام نشد."}); }
});
async function sendTopupNotification(topup, receiptBuffer = null) {
  const message = `💳 درخواست افزایش موجودی
🧾 کد: ${topup.id}
👤 ${topup.profile.first_name} ${topup.profile.last_name}
🆔 ${topup.profile.username ? "@" + topup.profile.username : topup.userId}
روش: ${topup.method === "card" ? "کارت‌به‌کارت" : "TON"}
مبلغ: ${topup.amountLabel}
معادل شارژ حساب در صورت تأیید: ${Number(topup.amountToman).toLocaleString("fa-IR")} تومان
${topup.note ? "توضیحات: " + topup.note : ""}

⚠️ با تأیید این درخواست دقیقاً همین مبلغ تومانی به موجودی کاربر اضافه می‌شود. ابتدا تراکنش را بررسی کن.`;

  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      if (receiptBuffer) {
        await bot.telegram.sendPhoto(
          ADMIN_CHAT_ID,
          { source: receiptBuffer, filename: `receipt-${topup.id}.jpg` },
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
  if (receiptBuffer) {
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
      amountToman = Math.round(Number(body.amountToman));
      if (!Number.isFinite(amountToman) || amountToman < 1000 || amountToman > 1000000000) {
        return res.status(400).json({error:"مبلغ کارت‌به‌کارت معتبر نیست."});
      }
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
    const notified = await sendTopupNotification(topup, receiptBuffer);
    res.json({
      success:true, id, status:"pending", amountToman,
      adminNotified: notified,
      notificationMessage: notified
        ? "درخواست ثبت شد و برای مدیریت ارسال شد."
        : "درخواست ذخیره شد، اما ارسال پیام به مدیریت ناموفق بود و باید از دستور بازیابی بات استفاده شود.",
      amountTon:method === "ton" ? Number(body.amountTon) : null,
      rateToman:method === "ton" ? Math.round(amountToman / Number(body.amountTon)) : null
    });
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
  if (status === "pending") return Markup.inlineKeyboard([[
    Markup.button.callback("🛠 شروع آماده‌سازی", `order:processing:${id}`),
    Markup.button.callback("❌ رد و بازگشت وجه", `order:rejected:${id}`)
  ]]);
  if (status === "processing") return Markup.inlineKeyboard([[
    Markup.button.callback("📦 ارسال شد", `order:shipped:${id}`),
    Markup.button.callback("❌ لغو و بازگشت وجه", `order:rejected:${id}`)
  ]]);
  if (status === "shipped") return Markup.inlineKeyboard([[Markup.button.callback("✅ تحویل شد", `order:completed:${id}`)]]);
  return Markup.inlineKeyboard([]);
}

// Telegram Login Widget callback payload is verified server-side using the bot token.
app.post("/api/auth/telegram", (req, res) => {
  if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({ error: "Forbidden origin" });
  const data = req.body || {};
  if (!verifyTelegramLogin(data)) return res.status(401).json({ error: "ورود تلگرام معتبر نیست یا منقضی شده است." });
  const profile = publicProfile(data);
  const token = signToken({ ...profile, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  res.json({ success: true, token, user: profile });
});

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
    const message = `🕷 سفارش جدید ${id}\n👤 ${profile.first_name} ${profile.last_name}\n🆔 ${profile.username ? "@"+profile.username : "بدون یوزرنیم"}\n\n${lines.join("\n")}\n\n💰 مبلغ پرداخت‌شده از کیف پول سایت: ${total.toLocaleString("fa-IR")} تومان\n📌 وضعیت: در انتظار آماده‌سازی`;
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

bot.action(/^order:(processing|shipped|completed|rejected):([A-Za-z0-9]+)$/, async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  const status = ctx.match[1], id = ctx.match[2], order = orders.find(o => o.id === id);
  if (!order) return ctx.answerCbQuery("سفارش پیدا نشد.");
  const allowed = {pending:["processing","rejected"],processing:["shipped","rejected"],shipped:["completed"],completed:[],rejected:[]};
  if (!(allowed[order.status] || []).includes(status)) return ctx.answerCbQuery("این مرحله قبلاً ثبت شده یا مجاز نیست.");
  const previousStatus = order.status, now = Date.now();
  order.status = status; order.updatedAt = now;
  order.statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  order.statusHistory.push({status,at:now});
  if (status === "rejected" && order.paymentMethod === "balance" && order.paymentStatus === "paid" && !order.refundedAt) {
    const uid = String(order.userId), refund = Number(order.total || 0);
    accountData.balances[uid] = Number(accountData.balances[uid] || 0) + refund;
    accountData.ledger.push({id:"RF"+order.id,userId:uid,type:"refund",amount:refund,orderId:order.id,description:"بازگشت وجه سفارش ردشده",createdAt:now});
    order.paymentStatus = "refunded"; order.refundedAt = now;
    saveAccountData();
  }
  saveOrders();
  await ctx.answerCbQuery("وضعیت سفارش به‌روزرسانی شد");
  try { await ctx.editMessageReplyMarkup(orderKeyboard(id,status).reply_markup); } catch(e) {}
  const labels = {processing:"در حال آماده‌سازی",shipped:"ارسال شده",completed:"تحویل شده",rejected:"رد شده و مبلغ به موجودی برگشت"};
  try { await bot.telegram.sendMessage(order.userId, `🕷 به‌روزرسانی سفارش ${id}\nوضعیت جدید: ${labels[status]}${status === "rejected" ? `\nمبلغ بازگشتی: ${Number(order.total||0).toLocaleString("fa-IR")} تومان` : ""}\nبرای جزئیات بیشتر وارد حساب کاربری سایت شو.`); } catch(e) { console.error("Customer status notification failed:",e.message); }
  await ctx.reply(`سفارش ${id}: ${labels[status]}`);
});

const SITE_URL = "https://12mlml12.github.io/spiderman/";
const MAIN_MENU = Markup.keyboard([
  ["🟢 خرید TON", "🔵 فروش TON"],
  ["⭐ خرید استارز", "🎁 خرید گیفت"],
  ["💎 خرید پریمیوم", "📦 پیگیری سفارش"],
  ["☎️ پشتیبانی"]
]).resize();

const supportWaiting = new Set();

function shopMessage(ctx, title, description) {
  return ctx.reply(
    `${title}\n\n${description}\n\nبرای ادامه وارد فروشگاه Spider Man شو:`,
    Markup.inlineKeyboard([[Markup.button.url("🕸 ورود به فروشگاه", SITE_URL)]])
  );
}

bot.start(async (ctx) => {
  const payload = String(ctx.startPayload || "");
  if (payload.startsWith("reg_")) {
    const challenge = payload.slice(4);
    const record = accountData.registrationChallenges[challenge];
    if (!record || record.expiresAt < Date.now()) return ctx.reply("این درخواست ساخت حساب منقضی شده است. دوباره از سایت روی ساخت حساب کاربری بزن.", MAIN_MENU);
    accountData.registrationChallenges[challenge].telegramId = String(ctx.from.id);
    saveAccountData();
    return ctx.reply("برای ساخت حساب Spider man، شماره تلفن متصل به همین حساب تلگرام را با زدن دکمه زیر به‌صورت داوطلبانه ارسال کن. فقط شماره خودت پذیرفته می‌شود.", Markup.keyboard([[Markup.button.contactRequest("📱 ارسال شماره تلفن من")], ["❌ انصراف"]]).resize().oneTime());
  }
  return ctx.reply(
    `🕷 به Spider Man خوش اومدی، ${ctx.from.first_name || "دوست من"}!\n\n` +
    `اینجا می‌تونی خدمات مربوط به TON، استارز، گیفت و پریمیوم رو ببینی، سفارشت رو ثبت کنی و وضعیتش رو پیگیری کنی.\n\n` +
    `از منوی پایین انتخاب کن تا راهنماییت کنم. 🕸`, MAIN_MENU
  );
});

bot.on("contact", async (ctx) => {
  const contact = ctx.message.contact;
  if (!contact || String(contact.user_id) !== String(ctx.from.id)) {
    return ctx.reply("⚠️ فقط شماره متصل به حساب تلگرام خودت قابل ثبت است. دوباره دکمه ارسال شماره من را بزن.");
  }
  const challengeEntry = Object.entries(accountData.registrationChallenges)
    .find(([, value]) => value.telegramId === String(ctx.from.id) && value.expiresAt > Date.now());
  if (!challengeEntry) return ctx.reply("درخواست ساخت حساب پیدا نشد یا منقضی شده است. دوباره از سایت شروع کن.", MAIN_MENU);
  const [challenge] = challengeEntry;
  delete accountData.registrationChallenges[challenge];
  const profile = publicProfile(ctx.from);
  accountData.phones[String(ctx.from.id)] = String(contact.phone_number || "");
  const ticket = crypto.randomBytes(24).toString("hex");
  accountData.loginTickets[ticket] = { profile, expiresAt: Date.now() + 10 * 60 * 1000 };
  saveAccountData();
  const loginUrl = `${SITE_URL}?tg_auth=${ticket}`;
  await ctx.reply("✅ شماره تلفن و شناسه تلگرامت ثبت شد. برای ورود به حساب سایت، روی لینک یک‌بارمصرف زیر بزن. این لینک تا ۱۰ دقیقه معتبر و فقط یک‌بار قابل استفاده است.", Markup.inlineKeyboard([[Markup.button.url("ورود به حساب Spider man", loginUrl)]]));
  await ctx.reply("از این به بعد برای ورود دوباره می‌توانی از گزینه ورود تلگرام در سایت استفاده کنی.", MAIN_MENU);
});
bot.hears("❌ انصراف", (ctx) => ctx.reply("فرآیند ساخت حساب لغو شد.", MAIN_MENU));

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
      if (item.receiptBase64) {
        const ext = item.receiptMime === "png" ? "png" : item.receiptMime === "webp" ? "webp" : "jpg";
        await bot.telegram.sendPhoto(
          ADMIN_CHAT_ID,
          { source: Buffer.from(item.receiptBase64, "base64"), filename: `receipt-${item.id}.${ext}` },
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
  "راهنمای سریع Spider Man\n\n🛒 برای ثبت سفارش، یکی از گزینه‌های خرید یا فروش رو انتخاب کن.\n📦 برای دیدن وضعیت سفارش‌های ثبت‌شده، «پیگیری سفارش» رو بزن.\n☎️ برای ارتباط با پشتیبانی، پیام خودت رو بعد از انتخاب «پشتیبانی» ارسال کن.",
  MAIN_MENU
));

bot.hears("🟢 خرید TON", (ctx) => shopMessage(ctx, "🟢 خرید TON", "مقدار موردنظرت رو در سایت انتخاب کن و مراحل ثبت سفارش رو انجام بده."));
bot.hears("🔵 فروش TON", (ctx) => shopMessage(ctx, "🔵 فروش TON", "برای ثبت درخواست فروش TON، وارد سایت شو و اطلاعات درخواستی رو با دقت وارد کن."));
bot.hears("⭐ خرید استارز", (ctx) => shopMessage(ctx, "⭐ خرید Telegram Stars", "تعداد استارز موردنیازت رو انتخاب کن و یوزرنیم تلگرامت رو هنگام ثبت سفارش بررسی کن."));
bot.hears("🎁 خرید گیفت", (ctx) => shopMessage(ctx, "🎁 خرید گیفت تلگرام", "گیفت موردنظرت رو در فروشگاه انتخاب کن و اطلاعات تحویل رو وارد کن."));
bot.hears("💎 خرید پریمیوم", (ctx) => shopMessage(ctx, "💎 خرید Telegram Premium", "برای مشاهده گزینه‌ها و ثبت سفارش پریمیوم وارد فروشگاه شو."));

bot.hears("📦 پیگیری سفارش", async (ctx) => {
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
  const statusNames = { pending: "⏳ در انتظار آماده‌سازی", processing: "🛠 در حال آماده‌سازی", shipped: "📦 ارسال شده", completed: "✅ تحویل شده", rejected: "❌ رد شده / مبلغ برگشت داده شد" };
  const lines = mine.map(o =>
    `🧾 ${o.id}\n📌 ${statusNames[o.status] || o.status}\n🛍 ${o.type || "سفارش"}`
  );
  return ctx.reply(`📦 آخرین سفارش‌های تو:\n\n${lines.join("\n\n")}\n\nبرای جزئیات بیشتر، بخش حساب کاربری سایت رو ببین.`, MAIN_MENU);
});

bot.hears("☎️ پشتیبانی", async (ctx) => {
  supportWaiting.add(ctx.from.id);
  await ctx.reply(
    "☎️ پشتیبانی Spider Man\n\nپیامت رو در یک پیام بفرست؛ درخواستت مستقیم برای پشتیبانی ارسال می‌شه. لطفاً اطلاعات حساس مثل رمز عبور یا کد ورودت رو ارسال نکن.\n\nبرای لغو، /cancel رو بزن."
  );
});

bot.command("cancel", (ctx) => {
  supportWaiting.delete(ctx.from.id);
  return ctx.reply("درخواست ارسال پیام به پشتیبانی لغو شد. هر زمان خواستی از منوی اصلی انتخاب کن.", MAIN_MENU);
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
  app.listen(PORT, "0.0.0.0", () => console.log(`Server running on port ${PORT}`));
  await bot.launch();
}
start().catch((err) => { console.error(err); process.exit(1); });
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
