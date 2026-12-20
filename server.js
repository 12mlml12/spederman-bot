const express = require("express");
const { Telegraf, Markup } = require("telegraf");

const app = express();
app.use(express.json({ limit: "20kb" }));

const bot = new Telegraf(process.env.BOT_TOKEN);

const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID;
const API_SECRET = process.env.API_SECRET;

app.get("/", (req, res) => {
  res.send("Spider man bot is running");
});

app.post("/api/orders", async (req, res) => {
  try {
    if (req.headers["x-api-secret"] !== API_SECRET) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { type, details } = req.body;

    if (
      typeof type !== "string" ||
      typeof details !== "object" ||
      details === null ||
      Array.isArray(details)
    ) {
      return res.status(400).json({ error: "Invalid order" });
    }

    const message =
      `🕷 سفارش جدید Spider man\n\n` +
      `📦 نوع سفارش: ${type}\n\n` +
      Object.entries(details)
        .map(([key, value]) => `${key}: ${String(value).slice(0, 500)}`)
        .join("\n");

    await bot.telegram.sendMessage(
      ADMIN_CHAT_ID,
      message,
      Markup.inlineKeyboard([
        [
          Markup.button.callback("✅ تأیید سفارش", "approve"),
          Markup.button.callback("❌ رد سفارش", "reject")
        ]
      ])
    );

    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Server error" });
  }
});

bot.start((ctx) => {
  ctx.reply(
    "🕷 به ربات Spider man خوش آمدید!\n\nاز منوی زیر استفاده کنید:",
    Markup.keyboard([
      ["🟢 خرید TON", "🔵 فروش TON"],
      ["⭐ خرید استارز", "🎁 خرید گیفت"],
      ["💎 خرید پریمیوم", "📦 پیگیری سفارش"],
      ["☎️ پشتیبانی"]
    ]).resize()
  );
});

bot.action("approve", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) {
    return ctx.answerCbQuery("دسترسی غیرمجاز");
  }

  await ctx.answerCbQuery("سفارش تأیید شد");
  await ctx.editMessageReplyMarkup();
  await ctx.reply("✅ سفارش تأیید شد.");
});

bot.action("reject", async (ctx) => {
  if (String(ctx.from.id) !== String(ADMIN_CHAT_ID)) {
    return ctx.answerCbQuery("دسترسی غیرمجاز");
  }

  await ctx.answerCbQuery("سفارش رد شد");
  await ctx.editMessageReplyMarkup();
  await ctx.reply("❌ سفارش رد شد.");
});

bot.catch((err) => console.error("Bot error:", err));

const PORT = Number(process.env.PORT) || 8080;

async function start() {
  if (!process.env.BOT_TOKEN ||
      !process.env.ADMIN_CHAT_ID ||
      !process.env.API_SECRET) {
    throw new Error("Missing environment variables");
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });

  await bot.launch();
}

start().catch(console.error);

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
