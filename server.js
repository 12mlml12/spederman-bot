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
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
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
