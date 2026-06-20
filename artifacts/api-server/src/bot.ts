import { Telegraf, Markup } from "telegraf";
import { logger } from "./lib/logger";
import type { Message } from "telegraf/types";

// ── Config ───────────────────────────────────────────────────────────────────
const ADMIN_USERNAME = "visuums";
let adminChatId: number | null = null;

// ── State types ──────────────────────────────────────────────────────────────
type UserState =
  | { type: "idle" }
  | { type: "waitingForAnonMessage"; promptMsgId: number }
  | { type: "waitingForAvatar"; promptMsgId: number };

type AdminState =
  | { type: "idle" }
  | { type: "replyingToUser"; targetUserId: number; promptMsgId: number };

const userStates = new Map<number, UserState>();
let adminState: AdminState = { type: "idle" };

// ── Conversation ID registry ─────────────────────────────────────────────────
let convCounter = 1;
const userToConv = new Map<number, string>();
const convToUser = new Map<string, number>();

function getConvId(userId: number): string {
  if (!userToConv.has(userId)) {
    const id = `#${convCounter++}`;
    userToConv.set(userId, id);
    convToUser.set(id, userId);
  }
  return userToConv.get(userId)!;
}

function getUserByConvId(convId: string): number | undefined {
  return convToUser.get(convId);
}

// ── Keyboards ────────────────────────────────────────────────────────────────
function mainKeyboard() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback("✉️ Написать анон", "anon_start"),
      Markup.button.url(
        "💸 Скинуть на Чудо",
        "https://www.donationalerts.com/r/leshaxpaimon",
      ),
    ],
    [
      Markup.button.callback("🖼 Предложить аву", "avatar_start"),
      Markup.button.callback("₿ Курс биткоина", "btc_price"),
    ],
  ]);
}

function cancelKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("❌ Отмена", "cancel")],
  ]);
}

function replyKeyboard(convId: string) {
  return Markup.inlineKeyboard([
    [Markup.button.callback("↩️ Ответить", `reply_${convId}`)],
  ]);
}

function userReplyKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("↩️ Ответить", "user_reply")],
  ]);
}

// ── Bitcoin price ─────────────────────────────────────────────────────────────
async function fetchBtcPrice(): Promise<string> {
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd,rub&include_24hr_change=true",
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      bitcoin: { usd: number; rub: number; usd_24h_change: number };
    };
    const { usd, rub, usd_24h_change } = data.bitcoin;
    const arrow = usd_24h_change >= 0 ? "📈 +" : "📉 ";
    const rubFmt = Math.round(rub).toLocaleString("ru-RU");
    const usdFmt = Math.round(usd).toLocaleString("en-US");
    return (
      `₿ <b>BTC</b>\n` +
      `💰 ${rubFmt} ₽  /  $${usdFmt}\n` +
      `${arrow}${usd_24h_change.toFixed(2)}% за последние 24 ч`
    );
  } catch (err) {
    logger.error({ err }, "BTC price fetch failed");
    return "😢 Не удалось получить курс биткоина. Попробуйте позже.";
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
async function safeDeleteMessage(
  bot: Telegraf,
  chatId: number,
  msgId: number,
) {
  try {
    await bot.telegram.deleteMessage(chatId, msgId);
  } catch {
    // message may already be deleted or too old
  }
}

/** Строка с данными отправителя — видна только в сообщении для админа */
function senderTag(from: { id: number; username?: string; first_name: string; last_name?: string }): string {
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ");
  const usernameLink = from.username
    ? `<a href="tg://user?id=${from.id}">@${from.username}</a>`
    : `<a href="tg://user?id=${from.id}">${name}</a>`;
  return `\n\n<tg-spoiler>👤 ${usernameLink} · ID: <code>${from.id}</code></tg-spoiler>`;
}

// ── Bot setup ─────────────────────────────────────────────────────────────────
export function startBot(): void {
  const token = process.env["TELEGRAM_BOT_TOKEN"];

  if (!token) {
    logger.warn("TELEGRAM_BOT_TOKEN not set — бот не запущен");
    return;
  }

  const bot = new Telegraf(token);

  // /start
  bot.start(async (ctx) => {
    const userId = ctx.from.id;
    const username = ctx.from.username;

    if (username === ADMIN_USERNAME) {
      adminChatId = userId;
      logger.info({ userId }, "Admin registered");
    }

    userStates.set(userId, { type: "idle" });

    // Notify admin that someone started the bot (hidden from the user)
    if (adminChatId !== null && userId !== adminChatId) {
      const tag = senderTag(ctx.from);
      await bot.telegram.sendMessage(
        adminChatId,
        `🚀 Кто-то запустил бота${tag}`,
        { parse_mode: "HTML" },
      );
    }

    await ctx.reply("Привет! Выбери, что хочешь сделать 👇", {
      ...mainKeyboard(),
      parse_mode: "HTML",
    });
  });

  // ── Callbacks ──────────────────────────────────────────────────────────────

  // Написать анон
  bot.action("anon_start", async (ctx) => {
    await ctx.answerCbQuery();
    const userId = ctx.from.id;
    const msgId = (ctx.callbackQuery.message as Message.TextMessage).message_id;

    userStates.set(userId, { type: "waitingForAnonMessage", promptMsgId: msgId });

    await ctx.editMessageText(
      "✉️ <b>Напишите своё сообщение</b> — оно будет анонимным:",
      { parse_mode: "HTML", ...cancelKeyboard() },
    );
  });

  // Предложить аву
  bot.action("avatar_start", async (ctx) => {
    await ctx.answerCbQuery();
    const userId = ctx.from.id;
    const msgId = (ctx.callbackQuery.message as Message.TextMessage).message_id;

    userStates.set(userId, { type: "waitingForAvatar", promptMsgId: msgId });

    await ctx.editMessageText(
      "🖼 <b>Предложите Леше аву!</b> Скиньте её прямо сюда. Всё анонимно).",
      { parse_mode: "HTML", ...cancelKeyboard() },
    );
  });

  // Курс биткоина
  bot.action("btc_price", async (ctx) => {
    await ctx.answerCbQuery("Загружаю курс…");
    const text = await fetchBtcPrice();
    await ctx.editMessageText(text, {
      parse_mode: "HTML",
      ...mainKeyboard(),
    });
  });

  // Отмена — сброс состояния + главное меню
  bot.action("cancel", async (ctx) => {
    await ctx.answerCbQuery();
    const userId = ctx.from.id;

    // Reset admin reply state if admin cancels
    if (adminChatId !== null && userId === adminChatId) {
      adminState = { type: "idle" };
    }

    userStates.set(userId, { type: "idle" });

    await ctx.editMessageText("Выбери действие 👇", mainKeyboard());
  });

  // Пользователь нажимает "Ответить" на ответ от админа
  bot.action("user_reply", async (ctx) => {
    await ctx.answerCbQuery();
    const userId = ctx.from.id;

    const sent = await ctx.reply(
      "✉️ <b>Напишите своё сообщение</b> — оно будет анонимным:",
      { parse_mode: "HTML", ...cancelKeyboard() },
    );

    userStates.set(userId, {
      type: "waitingForAnonMessage",
      promptMsgId: sent.message_id,
    });
  });

  // Админ нажимает "Ответить [#N]"
  bot.action(/^reply_(.+)$/, async (ctx) => {
    await ctx.answerCbQuery();
    const userId = ctx.from.id;

    if (adminChatId === null || userId !== adminChatId) return;

    const convId = (ctx.match as RegExpMatchArray)[1]!;
    const targetUserId = getUserByConvId(convId);
    if (!targetUserId) {
      await ctx.answerCbQuery("Сессия устарела 😕");
      return;
    }

    const sent = await ctx.reply("✍️ Введите ваш ответ:", cancelKeyboard());

    adminState = {
      type: "replyingToUser",
      targetUserId,
      promptMsgId: sent.message_id,
    };
  });

  // ── Messages ───────────────────────────────────────────────────────────────
  bot.on("message", async (ctx) => {
    const userId = ctx.from.id;
    const username = ctx.from.username;

    // Register admin on first message
    if (username === ADMIN_USERNAME && adminChatId === null) {
      adminChatId = userId;
      logger.info({ userId }, "Admin registered via message");
    }

    const isAdmin = adminChatId !== null && userId === adminChatId;

    // ── Admin is replying to a user ──────────────────────────────────────────
    if (isAdmin && adminState.type === "replyingToUser") {
      const { targetUserId, promptMsgId } = adminState;
      adminState = { type: "idle" };

      // Delete admin prompt
      await safeDeleteMessage(bot, adminChatId!, promptMsgId);

      if (!("text" in ctx.message)) {
        await ctx.reply("Отправьте текстовый ответ.", cancelKeyboard());
        // Restore admin state? No — just let them start over
        return;
      }

      const replyText = ctx.message.text;
      const convId = getConvId(targetUserId);

      // Send reply to user
      try {
        await bot.telegram.sendMessage(
          targetUserId,
          `💬 <b>Ответ от Лёши:</b>\n\n${replyText}`,
          { parse_mode: "HTML", ...userReplyKeyboard() },
        );
        await ctx.reply(`✅ Ответ отправлен пользователю ${convId}`);
      } catch {
        await ctx.reply(`❌ Не удалось доставить ответ пользователю ${convId}`);
      }
      return;
    }

    const state = userStates.get(userId) ?? { type: "idle" };

    // ── Ожидаем анонимное сообщение ──────────────────────────────────────────
    if (state.type === "waitingForAnonMessage") {
      if (!("text" in ctx.message)) {
        await ctx.reply("Пожалуйста, отправьте <b>текстовое</b> сообщение ✉️", {
          parse_mode: "HTML",
        });
        return;
      }

      const text = ctx.message.text;
      const convId = getConvId(userId);

      // Delete prompt
      await safeDeleteMessage(bot, userId, state.promptMsgId);
      userStates.set(userId, { type: "idle" });

      // Confirm to user + main menu
      await ctx.reply(
        "✅ Сообщение отправлено! В скором времени он ответит (наверное XD) 😄",
        mainKeyboard(),
      );

      // Forward to admin (with hidden sender tag)
      if (adminChatId !== null) {
        const tag = senderTag(ctx.from);
        await bot.telegram.sendMessage(
          adminChatId,
          `📨 <b>Анонимное сообщение ${convId}:</b>\n\n${text}${tag}`,
          { parse_mode: "HTML", ...replyKeyboard(convId) },
        );
      } else {
        logger.warn("Admin not registered, anonymous message lost");
      }
      return;
    }

    // ── Ожидаем аву ──────────────────────────────────────────────────────────
    if (state.type === "waitingForAvatar") {
      if (!("photo" in ctx.message)) {
        await ctx.reply(
          "❌ Это не фото! Отправь аву <b>фото</b> 📸",
          { parse_mode: "HTML", ...cancelKeyboard() },
        );
        return;
      }

      // Delete prompt
      await safeDeleteMessage(bot, userId, state.promptMsgId);
      userStates.set(userId, { type: "idle" });

      const photos = ctx.message.photo;
      const bestPhoto = photos[photos.length - 1]!;

      // Forward to admin (with hidden sender tag)
      if (adminChatId !== null) {
        const tag = senderTag(ctx.from);
        await bot.telegram.sendPhoto(adminChatId, bestPhoto.file_id, {
          caption: `🖼 Новая предложенная ава${tag}`,
          parse_mode: "HTML",
        });
      }

      // Return user to main menu
      await ctx.reply("✅ Ава отправлена! Спасибо 😊", mainKeyboard());
      return;
    }

    // ── Idle — просто показываем меню ────────────────────────────────────────
    await ctx.reply("Выбери действие 👇", mainKeyboard());
  });

  bot.launch();
  logger.info("Telegram bot запущен");

  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}
