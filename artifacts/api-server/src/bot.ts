import { Telegraf } from "telegraf";
import { logger } from "./lib/logger";

export function startBot(): void {
  const token = process.env["TELEGRAM_BOT_TOKEN"];

  if (!token) {
    logger.warn("TELEGRAM_BOT_TOKEN not set — бот не запущен");
    return;
  }

  const bot = new Telegraf(token);

  bot.start(async (ctx) => {
    await ctx.reply("Привет! Нажми кнопку ниже, чтобы написать в личку 👇", {
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: "✉️ Написать в лс",
              url: "https://t.me/visuums",
            },
          ],
        ],
      },
    });
  });

  bot.launch();
  logger.info("Telegram bot запущен (polling)");

  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}
