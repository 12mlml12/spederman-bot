const express = require("express");
const { Telegraf, Markup } = require("telegraf");

const app = express();
app.use(express.json({ limit: "20kb" }));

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
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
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
    const message = `🕷 سفارش جدید Spider man\n\n📦 نوع سفارش: ${type}\n\n${lines.join("\n")}`;

    await bot.telegram.sendMessage(ADMIN_CHAT_ID, message, Markup.inlineKeyboard([[
      Markup.button.callback("✅ تأیید سفارش", "approve"),
      Markup.button.callback("❌ رد سفارش", "reject")
    ]]));
    res.json({ success: true });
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
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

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
function publicProfile(user) {
  return {
    id: String(user.id),
    first_name: String(user.first_name || ""),
    last_name: String(user.last_name || ""),
    username: String(user.username || ""),
    photo_url: String(user.photo_url || "")
  };
}
function orderKeyboard(id) {
  return Markup.inlineKeyboard([[
    Markup.button.callback("✅ تأیید سفارش", `order:approved:${id}`),
    Markup.button.callback("❌ رد سفارش", `order:rejected:${id}`)
  ]]);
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
    .map(({ id, type, details, total, status, createdAt, updatedAt }) =>
      ({ id, type, details, total, status, createdAt, updatedAt }));
  res.json({ success: true, orders: mine });
});

app.post("/api/account/orders", requireUser, async (req, res) => {
  try {
    if (req.headers.origin !== SITE_ORIGIN) return res.status(403).json({ error: "Forbidden origin" });
    const { items, details = {} } = req.body || {};
    if (!Array.isArray(items) || items.length < 1 || items.length > 30 ||
        !details || typeof details !== "object" || Array.isArray(details)) {
      return res.status(400).json({ error: "سبد خرید یا اطلاعات سفارش معتبر نیست." });
    }
    const cleanItems = items.map(item => ({
      name: String(item?.name || "").slice(0, 100),
      quantity: Math.max(1, Math.min(999, Number(item?.quantity) || 1)),
      price: Math.max(0, Math.min(1e12, Number(item?.price) || 0))
    }));
    if (cleanItems.some(x => !x.name)) return res.status(400).json({ error: "نام محصول نامعتبر است." });
    const id = "SP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
    const total = cleanItems.reduce((sum, x) => sum + x.price * x.quantity, 0);
    const profile = publicProfile(req.telegramUser);
    const order = {
      id, userId: String(profile.id), profile, type: "سفارش سبد خرید",
      items: cleanItems, details: Object.fromEntries(Object.entries(details).slice(0, 15)
        .map(([k, v]) => [String(k).slice(0, 80), String(v).slice(0, 500)])),
      total, status: "pending", createdAt: Date.now(), updatedAt: Date.now()
    };
    orders.push(order);
    saveOrders();
    const lines = cleanItems.map(x => `• ${x.name} × ${x.quantity} — ${x.price * x.quantity}`);
    const message = `🕷 سفارش جدید ${id}\n👤 ${profile.first_name} ${profile.last_name}\n🆔 ${profile.username ? "@" + profile.username : "بدون یوزرنیم"}\n\n${lines.join("\n")}\n\n💰 جمع: ${total}\n📌 وضعیت: در انتظار بررسی`;
    try { await bot.telegram.sendMessage(ADMIN_CHAT_ID, message, orderKeyboard(id)); }
    catch (notifyError) { console.error("Admin notification failed:", notifyError.message); }
    res.json({ success: true, order: { id, status: order.status, total } });
  } catch (error) {
    console.error("Authenticated order failed:", error.message);
    res.status(500).json({ error: "ثبت سفارش انجام نشد." });
  }
});

bot.action(/^order:(approved|rejected):([A-Za-z0-9]+)$/, async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  const status = ctx.match[1];
  const id = ctx.match[2];
  const order = orders.find(o => o.id === id);
  if (!order) return ctx.answerCbQuery("سفارش پیدا نشد.");
  if (order.status !== "pending") return ctx.answerCbQuery("وضعیت این سفارش قبلاً مشخص شده است.");
  order.status = status;
  order.updatedAt = Date.now();
  saveOrders();
  await ctx.answerCbQuery(status === "approved" ? "سفارش تأیید شد" : "سفارش رد شد");
  await ctx.editMessageReplyMarkup();
  await ctx.reply(`${status === "approved" ? "✅" : "❌"} سفارش ${id} ${status === "approved" ? "تأیید" : "رد"} شد.`);
  try {
    await bot.telegram.sendMessage(order.userId,
      `${status === "approved" ? "✅ سفارش شما تأیید شد." : "❌ سفارش شما رد شد."}\nکد پیگیری: ${id}\nبرای مشاهده جزئیات وارد حساب کاربری سایت شو.`);
  } catch (notifyError) {
    console.error("Customer notification failed:", notifyError.message);
  }
});

bot.start((ctx) => ctx.reply(
  "🕷 به ربات Spider man خوش آمدید!\n\nاز منوی زیر استفاده کنید:",
  Markup.keyboard([
    ["🟢 خرید TON", "🔵 فروش TON"],
    ["⭐ خرید استارز", "🎁 خرید گیفت"],
    ["💎 خرید پریمیوم", "📦 پیگیری سفارش"],
    ["☎️ پشتیبانی"]
  ]).resize()
));

bot.action("approve", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  await ctx.answerCbQuery("سفارش تأیید شد");
  await ctx.editMessageReplyMarkup();
  await ctx.reply("✅ سفارش تأیید شد.");
});
bot.action("reject", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) return ctx.answerCbQuery("دسترسی غیرمجاز");
  await ctx.answerCbQuery("سفارش رد شد");
  await ctx.editMessageReplyMarkup();
  await ctx.reply("❌ سفارش رد شد.");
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
