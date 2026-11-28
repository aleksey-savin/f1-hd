const { createHash } = require("node:crypto");
const { drainEvents } = require("../services/notifications/sourceEvents");
const { recipientCanViewTicket } = require("../services/notifications/deliveryAccess");
const { richMail } = require("../services/notifications/richMail");

const logger = require("../utils/logger");
const {
  ticketEvent,
  commentEvent,
  worksEvent,
  ticketBlocks,
  commentBlocks,
  worksBlocks,
  deadlineRow,
  contextLine,
  personName,
  escapeHtml,
} = require("../services/telegramMessage");
const { resolveTimezone } = require("../utils/datetime");
const { htmlToPlainLines } = require("../helpers/htmlToPlainText");
const { ticketSubjectTag } = require("../services/emailReplyStripper");

/**
 * Описание заявки для Telegram: цитатой под темой. Разметку туда переслать
 * нельзя (`<p>` роняет отправку ошибкой разбора), а длинное описание бывает на
 * десятки тысяч знаков при лимите 4096 на всё сообщение — поэтому текстом и с
 * обрезкой. Длинное Telegram свернёт сам (`expandable` у цитаты).
 */
const TG_DESCRIPTION_LIMIT = 1000;
const tgDescription = (ticket) =>
  htmlToPlainLines(ticket?.description, TG_DESCRIPTION_LIMIT);

const Notification = require("../models//notification");
const { Ticket } = require("../models//ticket");
const Comment = require("../models//comment");
const Preferences = require("../models//preferences");
const User = require("../models//user");
const Work = require("../models/work");
const Company = require("../models/company");
const Subdivision = require("../models/subdivision");
const { logAiTicketEvent } = require("../services/aiTicketLog");
const { permissionFilter } = require("@/services/permissions");
const { mailSignatureHtml, escapeHtml: escapeAttribute } = require("@/services/brand");
const { mailContactLine } = require("@/services/mailContactLine");
const {
  notifyTicketEvent,
  notifyCommentEvent,
  notifyWorksEvent,
} = require("../services/inAppNotifications");
const {
  resolveClientTimezone,
  formatClientTimeLabel,
} = require("../services/clientTimezone");


// Сколько ждать распознавание звонка, прежде чем уведомить без него. С запасом:
// асинхронное распознавание Yandex опрашивается до шести минут, следом идёт
// AI-итог. Слишком короткий срок отправит уведомление с текстом письма вместо
// итога звонка, слишком длинный — задержит его на всё это время.
const SPEECH_PENDING_TTL_MS = 15 * 60 * 1000;

// Строка «У клиента сейчас: 🌙 Москва, 03:14 (−7 ч)» для уведомления
// ответственному — исполнитель часто звонит прямо из телеграма. Пустая строка,
// если время у клиента совпадает с нашим; ошибка подписи не должна ронять
// рассылку, поэтому всё в try/catch.
const clientTimeLine = async (ticket, applicant, prefs) => {
  try {
    const [subdivision, company] = await Promise.all([
      applicant?.subdivision
        ? Subdivision.findById(applicant.subdivision)
            .select("name parent timezone")
            .lean()
        : null,
      ticket.company?._id
        ? Company.findById(ticket.company._id).select("alias timezone").lean()
        : null,
    ]);

    const { timezone } = await resolveClientTimezone({
      user: applicant,
      subdivision,
      company,
      preferences: prefs,
    });

    const label = formatClientTimeLabel({
      timezone,
      orgTimezone: resolveTimezone(prefs),
    });

    return label ? `У клиента сейчас: ${label}` : "";
  } catch {
    return "";
  }
};

// Срок для строки уведомления «в приложении»: «15 сентября, 18:00» в поясе
// организации — тот же формат, что в почтовой ветке «update deadline»
const deadlineLabel = (date, prefs) =>
  new Date(date).toLocaleDateString("ru", {
    timeZone: resolveTimezone(prefs),
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

// Адресат «группа команды»: chatId + ветка форум-группы (общая для групповых
// уведомлений и табло статусов; пустая — General/не форум)
const groupChatTo = (prefs) => {
  const { chatId, messageThreadId } = prefs?.notify?.byTelegram || {};
  return {
    chatId,
    globalChat: true,
    ...(messageThreadId ? { messageThreadId } : {}),
  };
};

// Inline-кнопка Telegram со ссылкой на заявку (заменяет текстовые <a href> в уведомлениях).
// Telegram отклоняет inline-кнопки с невалидным URL (localhost/127.* и пустой ADDRESS)
// ошибкой BUTTON_URL_INVALID, что роняет всю отправку. В таких случаях (например, в dev)
// кнопку не добавляем — сообщение уходит без неё.
/**
 * Кнопка «Подробнее» — ВСЕГДА ссылка на страницу заявки в приложении. Ничем
 * другим она не бывает: это одно действие с одним смыслом.
 *
 * Единственная причина, по которой её может не быть, — `ADDRESS` не годится в
 * ссылку. Telegram отклоняет кнопку на localhost (`BUTTON_URL_INVALID`) и
 * роняет при этом ВСЁ сообщение, то есть уведомление не доходит вовсе; лучше
 * выпустить его без кнопки. Раньше это происходило молча — теперь в журнале
 * остаётся строка с причиной, потому что «кнопка пропала» иначе выглядит
 * поломкой кода, а не настройкой окружения.
 */
let addressWarned = false;

/** Адрес заявки в приложении. Пустой ADDRESS — единственное, что его отменяет. */
const ticketUrl = (num) => {
  const base = process.env.ADDRESS || "";
  if (!base) return null;

  // Диагноз раз на процесс: Telegram не примет ссылку на localhost, и понять
  // это по отсутствующей кнопке невозможно.
  const isLocal = /\/\/(localhost|127\.|0\.0\.0\.0|\[?::1)/i.test(base);
  if ((isLocal || !/^https?:\/\//i.test(base)) && !addressWarned) {
    addressWarned = true;
    logger.log(
      "warn",
      `ADDRESS="${base}" не годится в ссылку Telegram: кнопка будет отброшена при отправке (нужен публичный http(s)-адрес)`,
      { module: "notifications" },
    );
  }

  return `${base}/tickets/${num}`;
};

/**
 * Кнопка «Подробнее» — В КАЖДОМ уведомлении и ВСЕГДА ссылкой на страницу
 * заявки в приложении.
 *
 * Раньше её здесь молча не добавляли, если `ADDRESS` не годился в ссылку. Это
 * решало не ту задачу: уведомление доходило, но кнопки не было НИКОГДА, и
 * выглядело это поломкой. Теперь кнопка ставится всегда, а разбирается с
 * негодной ссылкой тот, кто единственный знает ответ Telegram, — отправщик:
 * получив `BUTTON_URL_INVALID`, он повторяет отправку без разметки, так что
 * уведомление не теряется (`tg-service/src/workers/outbox.ts`).
 */
const ticketButton = (num) => {
  const url = ticketUrl(num);
  if (!url) return undefined;
  return { inline_keyboard: [[{ text: "Подробнее", url }]] };
};

/**
 * Работы относятся сразу к нескольким заявкам, поэтому кнопка на каждую: одна
 * «Подробнее» здесь не отвечает на вопрос «подробнее о которой».
 */
const worksButtons = (tickets) => {
  const rows = tickets
    .map((num) => ({ num, url: ticketUrl(num) }))
    .filter(({ url }) => url)
    .map(({ num, url }) => [{ text: `Заявка ${num}`, url }]);

  return rows.length ? { inline_keyboard: rows } : undefined;
};


async function enqueue(event, delivery) {
  const recipient = delivery.recipientUserId || "group";
  const _id = createHash("sha256").update(`${event.id}:${delivery.instrument}:${recipient}`).digest("hex").slice(0, 24);
  try {
    await new Notification({ ...delivery, _id }).save();
  } catch (error) {
    if (error.code !== 11000 || !error.keyPattern?._id) throw error;
  }
}

function channelGates(prefs, ticket) {
  const allowed = new Map();
  const canView = user => {
    if (!user) return false;
    const id = String(user._id);
    if (!allowed.has(id)) allowed.set(id, recipientCanViewTicket(user, ticket));
    return allowed.get(id);
  };
  return {
    notifyTgGroup: prefs.notify?.byTelegram?.sendToGroup && prefs.notify?.byTelegram?.isActive,
    notifyTg: async (user, category) => prefs.notify?.byTelegram?.isActive && user?.telegramBot?.isActive &&
      user.telegramBot.chatId && prefs.notify?.personal?.[category] &&
      user.notify?.byTelegram?.[category] !== false && await canView(user),
    notifyEmail: async (user, category) => prefs.notify?.byEmail?.isActive && user?.email &&
      prefs.notify?.personal?.[category] && user.notify?.byEmail?.[category] !== false && await canView(user),
  };
}

async function deliverTicket(event, source, prefs) {
  const ticket = event.data;
  const liveTicket = await Ticket.findById(ticket._id).lean();
  if (!liveTicket) return;
  if (ticket.aiSpeech?.status === "pending") {
    ticket.title = source.title;
    ticket.description = source.description;
    if (source.aiSpeech?.status === "pending") {
      const expired = await Ticket.updateOne({ _id: ticket._id, "aiSpeech.status": "pending", "aiSpeech.startedAt": source.aiSpeech.startedAt ?? null },
        { $set: { "aiSpeech.status": "error" } });
      if (expired.modifiedCount) await logAiTicketEvent(ticket._id, "Распознавание записи звонка прервалось: сервис перезапустился, пока оно шло", "warning");
    }
  }
  const { notifyTgGroup, notifyTg, notifyEmail } = channelGates(prefs, liveTicket);
  const lastAction = ticket.notifications.lastAction;
  const applicant = ticket.applicantId && await User.findById(ticket.applicantId);
  ticket.applicantId = applicant;
  if (ticket.finishedBy) ticket.finishedBy = await User.findById(ticket.finishedBy).select("firstName lastName").lean();
  let clientTimePromise;
  const clientTime = () =>
    (clientTimePromise ??= clientTimeLine(ticket, applicant, prefs));

  const clientTimeRow = async () => {
    const line = await clientTime();
    return line ? ["У клиента", line.replace(/^У клиента сейчас:\s*/, "")] : null;
  };

  await notifyTicketEvent({
    ticket, liveTicket, event,
    prefs,
    deadlineText: ticket.deadline
      ? `Новый срок: ${deadlineLabel(ticket.deadline, prefs)}`
      : "Срок снят",
  });

  switch (lastAction) {
    case "new ticket":

      if (notifyTgGroup) {
        await enqueue(event, {
          instrument: "telegram",
          ticketId: ticket._id,
          to: groupChatTo(prefs),
          text: ticketEvent({
              emoji: "⭐️",
              event: "Новая заявка",
              ticket,
              quoted: tgDescription(ticket),
              lines: [contextLine(ticket)],
            }),
          richMessage: ticketBlocks({
            emoji: "⭐️",
            event: "Новая заявка",
            ticket,
            quoted: tgDescription(ticket),
            rows: [deadlineRow(ticket, resolveTimezone(prefs))],
          }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      if (await notifyTg(applicant, "newTicket")) {
        await enqueue(event, {
          instrument: "telegram",
          ticketId: ticket._id,
          recipientUserId: applicant._id,
          to: {
            chatId: applicant.telegramBot.chatId,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          text: ticketEvent({
              emoji: "⭐️",
              event: "Новая заявка",
              ticket,
              quoted: tgDescription(ticket),
            }),
          richMessage: ticketBlocks({
            emoji: "⭐️",
            event: "Новая заявка",
            ticket,
            quoted: tgDescription(ticket),
            rows: [deadlineRow(ticket, resolveTimezone(prefs))],
          }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      for (let responsible of ticket.responsibles) {
        const resp = await User.findById(responsible._id);

        if (
          await notifyTg(resp, "respStateUpdate") &&
          !responsible.isNotified?.telegram
        ) {
          await enqueue(event, {
            instrument: "telegram",
            ticketId: ticket._id,
            recipientUserId: resp._id,
            to: {
              chatId: resp.telegramBot.chatId,
              responsible: `${resp.lastName} ${resp.firstName}`,
            },
            text: ticketEvent({
              emoji: "🟢",
              event: "Вы в списке ответственных",
              ticket,
              rows: [await clientTimeRow()],
            }),
            richMessage: ticketBlocks({
              emoji: "🟢",
              event: "Вы в списке ответственных",
              ticket,
              rows: [await clientTimeRow()],
            }),
            replyMarkup: ticketButton(ticket.num),
          });

        }
      }

      if (
        await notifyEmail(applicant, "newTicket") &&
        !applicant.isServiceAccount
      ) {
        await enqueue(event, {
          instrument: "email",
          ticketId: ticket._id,
          recipientUserId: applicant._id,
          to: {
            email: applicant.email,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          title: `${ticketSubjectTag(ticket.num)} Создана новая Заявка`,
          text: `
                        <div>
                            <h3>Создана новая Заявка ${escapeHtml(ticket.num)}.</h3>
                            <p>${escapeHtml(applicant.firstName)},</p>
                            <p>
                                По вашему обращению создана заявка ${escapeHtml(ticket.num)}. Мы передадим
                                её специалисту и сообщим Вам, как только он примет её в работу.
                            </p>
                            <p>
                                ${mailContactLine(prefs)}
                            </p>
                            <p>Подробнее: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</p>
                            ${mailSignatureHtml(prefs)}
                        </div>
                    `,
        });
      }

      for (let resp of ticket.responsibles) {
        const user = await User.findById(resp._id);
        if (!resp.isNotified?.email && await notifyEmail(user, "respStateUpdate")) {
          await enqueue(event, {
            instrument: "email",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Вы назначены ответственным(ой) за Заявку`,
            text: `
                                <div>
                                    <h3>Вы назначены ответственным(ой) за Заявку ${escapeHtml(ticket.num)}.</h3>
                                    <ul>
                                        <li>Компания: ${escapeHtml(ticket.company?.alias)}</li>
                                        <li>Инициатор: ${escapeHtml(ticket.applicantId?.lastName)} ${escapeHtml(ticket.applicantId?.firstName)}</li>
                                        <li>Тема: ${escapeHtml(ticket.title)}</li>
                                        <li>Описание: ${richMail(ticket.description)}</li>
                                        <li>Статус: ${escapeHtml(ticket.state)}</li>
                                        <li>Ссылка: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</li>
                                    </ul>
                                </div>
                            `,
          });

        }
      }

      break;

    case "process ticket":
      if (ticket.isClosed) {
        break;
      }

      for (let responsible of ticket.responsibles) {
        const resp = await User.findById(responsible._id);

        if (
          await notifyTg(resp, "respStateUpdate") &&
          !responsible.isNotified?.telegram
        ) {
          await enqueue(event, {
            instrument: "telegram",
            ticketId: ticket._id,
            recipientUserId: resp._id,
            to: {
              chatId: resp.telegramBot.chatId,
              responsible: `${resp.lastName} ${resp.firstName}`,
            },
            text: ticketEvent({
              emoji: "🟢",
              event: "Вы в списке ответственных",
              ticket,
              rows: [await clientTimeRow()],
            }),
            richMessage: ticketBlocks({
              emoji: "🟢",
              event: "Вы в списке ответственных",
              ticket,
              rows: [await clientTimeRow()],
            }),
            replyMarkup: ticketButton(ticket.num),
          });

        }
      }

      for (let resp of ticket.responsibles) {
        const user = await User.findById(resp._id);
        if (
          await notifyEmail(user, "respStateUpdate") &&
          !resp.isNotified?.email
        ) {
          await enqueue(event, {
            instrument: "email",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Вы назначены ответственным(ой) за Заявку`,
            text: `
                                <div>
                                    <h3>Вы назначены ответственным(ой) за Заявку ${escapeHtml(ticket.num)}.</h3>
                                    <ul>
                                        <li>Компания: ${escapeHtml(ticket.company?.alias)}</li>
                                        <li>Инициатор: ${escapeHtml(ticket.applicantId?.lastName)} ${escapeHtml(ticket.applicantId?.firstName)}</li>
                                        <li>Тема: ${escapeHtml(ticket.title)}</li>
                                        <li>Описание: ${richMail(ticket.description)}</li>
                                        <li>Статус: ${escapeHtml(ticket.state)}</li>
                                        <li>Ссылка: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</li>
                                    </ul>
                                </div>
                            `,
          });

        }
      }

      break;

    case "take ticket to work":

      if (await notifyTg(applicant, "ticketStateUpdate")) {
        await enqueue(event, {
          instrument: "telegram",
          ticketId: ticket._id,
          recipientUserId: applicant._id,
          to: {
            chatId: applicant.telegramBot?.chatId,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          text: ticketEvent({
              emoji: "📌",
              event: "Принята в работу",
              ticket,
            }),
          richMessage: ticketBlocks({
              emoji: "📌",
              event: "Принята в работу",
              ticket,
            }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      if (
        await notifyEmail(applicant, "ticketStateUpdate") &&
        !ticket.applicantId.isServiceAccount
      ) {
        await enqueue(event, {
          instrument: "email",
          ticketId: ticket._id,
          recipientUserId: ticket.applicantId._id,
          to: {
            email: ticket.applicantId.email,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          title: `${ticketSubjectTag(ticket.num)} Заявка ${ticket.num} принята в работу. ${ticket.title}`,
          text: `
                    <div>
                        <h3>Заявка ${escapeHtml(ticket.num)} принята в работу.</h3>
                        <p>${escapeHtml(ticket.applicantId?.firstName)},</p>
                        <p>
                            Мы уже работаем над Вашей заявкой и постараемся,
                            чтобы всё прошло гладко и без задержек.
                        </p>
                        <p>
                            ${mailContactLine(prefs)}
                        </p>
                        <p>Подробнее: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</p>
                        ${mailSignatureHtml(prefs)}
                    </div>
                    `,
        });
      }

      break;

    case "request help":

      for (let resp of ticket.responsibles) {
        const user = await User.findById(resp._id);
        if (
          await notifyTg(user, "respStateUpdate") &&
          !resp.isNotified?.telegram
        ) {
          await enqueue(event, {
            instrument: "telegram",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              chatId: user.telegramBot?.chatId,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            text: ticketEvent({
              emoji: "🟢",
              event: "Вы в списке ответственных",
              ticket,
              rows: [await clientTimeRow()],
            }),
            richMessage: ticketBlocks({
              emoji: "🟢",
              event: "Вы в списке ответственных",
              ticket,
              rows: [await clientTimeRow()],
            }),
            replyMarkup: ticketButton(ticket.num),
          });

        }
      }

      for (let resp of ticket.responsibles) {
        const user = await User.findById(resp._id);
        if (
          await notifyEmail(user, "respStateUpdate") &&
          !resp.isNotified?.email
        ) {
          await enqueue(event, {
            instrument: "email",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Вы назначены ответственным(ой) за Заявку`,
            text: `
                            <div>
                                <h3>Вы назначены ответственным(ой) за Заявку ${escapeHtml(ticket.num)}.</h3>
                                <ul>
                                    <li>Компания: ${escapeHtml(ticket.company?.alias)}</li>
                                    <li>Инициатор: ${escapeHtml(ticket.applicantId?.lastName)} ${escapeHtml(ticket.applicantId?.firstName)}</li>
                                    <li>Тема: ${escapeHtml(ticket.title)}</li>
                                    <li>Описание: ${richMail(ticket.description)}</li>
                                    <li>Статус: ${escapeHtml(ticket.state)}</li>
                                    <li>Ссылка: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</li>
                                </ul>
                            </div>
                        `,
          });

        }
      }

      break;

    case "reject ticket": {

      if (ticket.state === "Новая" && notifyTgGroup) {
        await enqueue(event, {
          instrument: "telegram",
          ticketId: ticket._id,
          to: groupChatTo(prefs),
          text: ticketEvent({
              emoji: "↩️",
              event: "Возвращена в статус «Новая»",
              ticket,
              lines: [contextLine(ticket)],
            }),
          richMessage: ticketBlocks({
              emoji: "↩️",
              event: "Возвращена в статус «Новая»",
              ticket,
            }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      const userRejected = await User.findById(
        ticket.rejected[ticket.rejected.length - 1].by,
      );
      for (let resp of ticket.responsibles) {
        const user = await User.findById(resp._id);

        if (await notifyTg(user, "respStateUpdate")) {
          await enqueue(event, {
            instrument: "telegram",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              chatId: user.telegramBot?.chatId,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            text: ticketEvent({
              emoji: "🟠",
              event: `${personName(userRejected)} снял(а) с себя заявку`,
              ticket,
              quoted: ticket.rejected[ticket.rejected.length - 1].reason,
            }),
            richMessage: ticketBlocks({
              emoji: "🟠",
              event: `${personName(userRejected)} снял(а) с себя заявку`,
              ticket,
              quoted: ticket.rejected[ticket.rejected.length - 1].reason,
            }),
            replyMarkup: ticketButton(ticket.num),
          });
        }
      }

      const managers = await User.find(
        await permissionFilter("ticket.manage"),
      );

      for (let user of managers) {
        const rejectedUser = await User.findById(
          ticket.rejected[ticket.rejected.length - 1].by,
        );
        if (!ticket.responsibles.some(person => String(person._id) === String(user._id)) && await notifyEmail(user, "respStateUpdate")) {
          await enqueue(event, {
            instrument: "email",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              manager: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Пользователь отказался от выполнения Заявки ${ticket.num}`,
            text: `
                            <div>
                                <h3>Пользователь отказался от выполнения Заявки ${escapeHtml(ticket.num)}.</h3>
                                <ul>
                                    <li>Имя: ${escapeHtml(rejectedUser?.lastName)} ${escapeHtml(rejectedUser?.firstName)}</li>
                                    <li>Причина: ${escapeHtml(ticket.rejected[
                                        ticket.rejected.length - 1
                                      ].reason)}</li>
                                    <li>Компания: ${escapeHtml(ticket.company?.alias)}</li>
                                    <li>Инициатор: ${escapeHtml(ticket.applicantId?.lastName)} ${escapeHtml(ticket.applicantId?.firstName)}</li>
                                    <li>Тема: ${escapeHtml(ticket.title)}</li>
                                    <li>Описание: ${richMail(ticket.description)}</li>
                                    <li>Статус: ${escapeHtml(ticket.state)}</li>
                                    <li>Ссылка: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</li>
                                </ul>
                            </div>
                        `,
          });
        }
      }

      for (let resp of ticket.responsibles) {
        const rejectedUser = await User.findById(
          ticket.rejected[ticket.rejected.length - 1].by,
        );

        const user = await User.findById(resp._id);

        if (await notifyEmail(user, "respStateUpdate")) {
          await enqueue(event, {
            instrument: "email",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Пользователь отказался от выполнения Заявки ${ticket.num}`,
            text: `
                            <div>
                                <h3>Пользователь отказался от выполнения Заявки ${escapeHtml(ticket.num)}.</h3>
                                <ul>
                                    <li>Имя: ${escapeHtml(rejectedUser?.lastName)} ${escapeHtml(rejectedUser?.firstName)}</li>
                                    <li>Причина: ${escapeHtml(ticket.rejected[
                                        ticket.rejected.length - 1
                                      ].reason)}</li>
                                    <li>Компания: ${escapeHtml(ticket.company?.alias)}</li>
                                    <li>Инициатор: ${escapeHtml(ticket.applicantId?.lastName)} ${escapeHtml(ticket.applicantId?.firstName)}</li>
                                    <li>Тема: ${escapeHtml(ticket.title)}</li>
                                    <li>Описание: ${richMail(ticket.description)}</li>
                                    <li>Статус: ${escapeHtml(ticket.state)}</li>
                                    <li>Ссылка: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</li>
                                </ul>
                            </div>
                        `,
          });
        }
      }

      break;

    }
    case "close ticket":

      if (notifyTgGroup) {
        await enqueue(event, {
          instrument: "telegram",
          ticketId: ticket._id,
          to: groupChatTo(prefs),
          text: ticketEvent({
              emoji: "✅",
              event: "Заявка закрыта",
              ticket,
              quoted: ticket.closingComment,
              quotedBy: personName(ticket.finishedBy),
            }),
          richMessage: ticketBlocks({
              emoji: "✅",
              event: "Заявка закрыта",
              ticket,
              quoted: ticket.closingComment,
              quotedBy: personName(ticket.finishedBy),
            }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      if (await notifyTg(applicant, "ticketStateUpdate")) {
        await enqueue(event, {
          instrument: "telegram",
          ticketId: ticket._id,
          recipientUserId: applicant._id,
          to: {
            chatId: applicant.telegramBot.chatId,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          text: ticketEvent({
              emoji: "✅",
              event: "Заявка закрыта",
              ticket,
              quoted: ticket.closingComment,
              quotedBy: personName(ticket.finishedBy),
            }),
          richMessage: ticketBlocks({
              emoji: "✅",
              event: "Заявка закрыта",
              ticket,
              quoted: ticket.closingComment,
              quotedBy: personName(ticket.finishedBy),
            }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      for (let responsible of ticket.responsibles) {
        const user = await User.findById(responsible._id);

        if (await notifyTg(user, "ticketStateUpdate")) {
          await enqueue(event, {
            instrument: "telegram",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              chatId: user.telegramBot?.chatId,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            text: ticketEvent({
              emoji: "✅",
              event: "Заявка закрыта",
              ticket,
              quoted: ticket.closingComment,
              quotedBy: personName(ticket.finishedBy),
            }),
            richMessage: ticketBlocks({
              emoji: "✅",
              event: "Заявка закрыта",
              ticket,
              quoted: ticket.closingComment,
              quotedBy: personName(ticket.finishedBy),
            }),
            replyMarkup: ticketButton(ticket.num),
          });
        }
      }

      if (
        await notifyEmail(applicant, "ticketStateUpdate") &&
        !ticket.applicantId.isServiceAccount
      ) {
        await enqueue(event, {
          instrument: "email",
          ticketId: ticket._id,
          recipientUserId: ticket.applicantId._id,
          to: {
            email: ticket.applicantId.email,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          title: `${ticketSubjectTag(ticket.num)} Заявка ${ticket.num} выполнена. ${ticket.title}`,
          text: `
                    <div>
                        <h3>Заявка ${escapeHtml(ticket.num)} выполнена.</h3>
                        <p>${escapeHtml(ticket.applicantId?.firstName)},</p>
                        <p>
                            Мы закончили работы по Заявке ${escapeHtml(ticket.num)}, тема: ${escapeHtml(ticket.title)}.
                        </p>
                        <p>Комментарий: ${richMail(ticket.closingComment)}</p>
                        <p>
                            ${mailContactLine(prefs)}
                        </p>
                        <p>Подробнее: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</p>
                        ${mailSignatureHtml(prefs)}
                    </div>
                `,
        });
      }

      for (let resp of ticket.responsibles) {
        const user = await User.findById(resp._id);
        if (await notifyEmail(user, "ticketStateUpdate")) {
          await enqueue(event, {
            instrument: "email",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Заявка ${ticket.num} выполнена. ${ticket.title}`,
            text: `
                        <div>
                            <h3>Заявка ${escapeHtml(ticket.num)} выполнена.</h3>
                            <p>${escapeHtml(user.firstName)},</p>
                            <p>
                                Закончены работы по Заявке ${escapeHtml(ticket.num)}, тема: ${escapeHtml(ticket.title)}.
                            </p>
                            <p>Комментарий: ${richMail(ticket.closingComment)}</p>
                            <p>Подробнее: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</p>
                        </div>
                    `,
          });
        }
      }

      break;

    case "back to work":

      if (notifyTgGroup) {
        await enqueue(event, {
          instrument: "telegram",
          ticketId: ticket._id,
          to: groupChatTo(prefs),
          text: ticketEvent({
              emoji: "↩️",
              event: "Возвращена в работу",
              ticket,
              quoted: ticket.returningComment,
            }),
          richMessage: ticketBlocks({
              emoji: "↩️",
              event: "Возвращена в работу",
              ticket,
              quoted: ticket.returningComment,
            }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      for (let responsible of ticket.responsibles) {
        const user = await User.findById(responsible._id);

        if (await notifyTg(user, "ticketStateUpdate")) {
          await enqueue(event, {
            instrument: "telegram",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              chatId: user.telegramBot?.chatId,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            text: ticketEvent({
              emoji: "↩️",
              event: "Возвращена в работу",
              ticket,
              quoted: ticket.returningComment,
            }),
            richMessage: ticketBlocks({
              emoji: "↩️",
              event: "Возвращена в работу",
              ticket,
              quoted: ticket.returningComment,
            }),
            replyMarkup: ticketButton(ticket.num),
          });
        }
      }

      if (await notifyTg(applicant, "ticketStateUpdate")) {
        await enqueue(event, {
          instrument: "telegram",
          ticketId: ticket._id,
          recipientUserId: applicant._id,
          to: {
            chatId: applicant.telegramBot?.chatId,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          text: ticketEvent({
              emoji: "↩️",
              event: "Возвращена в работу",
              ticket,
              quoted: ticket.returningComment,
            }),
          richMessage: ticketBlocks({
              emoji: "↩️",
              event: "Возвращена в работу",
              ticket,
              quoted: ticket.returningComment,
            }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      if (
        await notifyEmail(applicant, "ticketStateUpdate") &&
        !ticket.applicantId.isServiceAccount
      ) {
        await enqueue(event, {
          instrument: "email",
          ticketId: ticket._id,
          recipientUserId: ticket.applicantId._id,
          to: {
            email: ticket.applicantId.email,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          title: `${ticketSubjectTag(ticket.num)} Заявка ${ticket.num} возвращена в работу`,
          text: `
                    <div>
                        <h3>Заявка ${escapeHtml(ticket.num)} возвращена в работу.</h3>
                        <p>${escapeHtml(ticket.applicantId?.firstName)},</p>
                        <p>
                            Заявка ${escapeHtml(ticket.num)} возвращена в работу, тема: ${escapeHtml(ticket.title)}.
                        </p>
                        <p>Комментарий: ${richMail(ticket.returningComment)}</p>
                        <p>
                            ${mailContactLine(prefs)}
                        </p>
                        <p>Подробнее: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</p>
                        ${mailSignatureHtml(prefs)}
                    </div>
                    `,
        });
      }

      for (let resp of ticket.responsibles) {
        const user = await User.findById(resp._id);
        if (await notifyEmail(user, "ticketStateUpdate")) {
          await enqueue(event, {
            instrument: "email",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Заявка ${ticket.num} выполнена. ${ticket.title}`,
            text: `
                        <div>
                            <h3>Заявка ${escapeHtml(ticket.num)} выполнена.</h3>
                            <p>${escapeHtml(user.firstName)},</p>
                            <p>
                            Заявка ${escapeHtml(ticket.num)} возвращена в работу, тема: ${escapeHtml(ticket.title)}.
                        </p>
                        <p>Комментарий: ${richMail(ticket.returningComment)}</p>
                            <p>Подробнее: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</p>
                        </div>
                    `,
          });
        }
      }

      break;

    case "update deadline": {
      if (ticket.isClosed) {
        break;
      }

      const deadlineText = ticket.deadline
        ? new Date(ticket.deadline).toLocaleDateString("ru", {
            timeZone: resolveTimezone(prefs),
            month: "long",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "не задан";

      const deadlineRecipients = new Map(applicant ? [[String(applicant._id), applicant]] : []);
      for (const responsible of ticket.responsibles) {
        const responsibleId = responsible._id?.toString();
        if (!responsibleId || deadlineRecipients.has(responsibleId)) {
          continue;
        }
        const user = await User.findById(responsibleId);
        if (user) {
          deadlineRecipients.set(responsibleId, user);
        }
      }

      for (const user of deadlineRecipients.values()) {
        if (await notifyTg(user, "ticketDeadlineUpdate")) {
          await enqueue(event, {
            instrument: "telegram",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              chatId: user.telegramBot.chatId,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            text: ticketEvent({
              emoji: "⏰",
              event: "Срок изменён",
              ticket,
              rows: [["Новый срок", deadlineText]],
            }),
            richMessage: ticketBlocks({
              emoji: "⏰",
              event: "Срок изменён",
              ticket,
              rows: [["Новый срок", deadlineText]],
            }),
            replyMarkup: ticketButton(ticket.num),
          });
        }
      }

      for (const user of deadlineRecipients.values()) {
        if (await notifyEmail(user, "ticketDeadlineUpdate")) {
          await enqueue(event, {
            instrument: "email",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Изменён срок заявки ${ticket.num}`,
            text: `
                        <div>
                            <h3>Изменён срок заявки ${escapeHtml(ticket.num)}.</h3>
                            <ul>
                                <li>Компания: ${escapeHtml(ticket.company?.alias)}</li>
                                <li>Тема: ${escapeHtml(ticket.title)}</li>
                                <li>Новый срок: ${escapeHtml(deadlineText)}</li>
                                <li>Ссылка: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</li>
                            </ul>
                        </div>
                    `,
          });
        }
      }

      break;
    }

    case "join responsibles":
      break;

    default:
      logger.log("warn", "Ticket notification: unhandled lastAction", {
        ticketNum: ticket.num,
        lastAction,
      });
      break;
  }
};

async function deliverComment(event, prefs) {
  const comment = event.data;
  const ticket = event.tickets[0];
  if (!ticket) return;
  const liveTicket = await Ticket.findById(ticket._id).lean();
  if (!liveTicket) return;
  const { notifyTgGroup, notifyTg, notifyEmail } = channelGates(prefs, liveTicket);
  const lastAction = comment.notifications.lastAction;
  const authorId = String(comment.createdBy);
  comment.createdBy = await User.findById(comment.createdBy);
  const applicant = await User.findById(ticket.applicantId);
  const skipApplicant = comment.notifications?.skipApplicant === true;
  const telegramForComment = comment.notifications?.fromConversation !== true && comment.channel?.direction !== "in";

  await notifyCommentEvent({ comment, ticket, liveTicket, prefs, event });

  switch (lastAction) {
    case "new comment":

      if (
        telegramForComment &&
        !skipApplicant &&
        String(applicant?._id) !== authorId &&
        await notifyTg(applicant, "ticketNewComment")
      ) {
        await enqueue(event, {
          instrument: "telegram",
          commentId: comment._id,
          ticketId: ticket._id,
          recipientUserId: applicant._id,
          to: {
            chatId: applicant.telegramBot?.chatId,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          text: commentEvent({ comment, ticket }),
          richMessage: commentBlocks({ comment, ticket }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      if (telegramForComment && notifyTgGroup) {
        await enqueue(event, {
          instrument: "telegram",
          commentId: comment._id,
          ticketId: ticket._id,
          to: groupChatTo(prefs),
          text: commentEvent({ comment, ticket }),
          richMessage: commentBlocks({ comment, ticket }),
          replyMarkup: ticketButton(ticket.num),
        });
      }

      for (let responsible of ticket.responsibles) {
        const user = await User.findById(responsible._id);

        if (
          telegramForComment &&
          String(user?._id) !== authorId &&
          await notifyTg(user, "ticketNewComment")
        ) {
          await enqueue(event, {
            instrument: "telegram",
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              chatId: user.telegramBot.chatId,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            text: commentEvent({ comment, ticket }),
            richMessage: commentBlocks({ comment, ticket }),
            replyMarkup: ticketButton(ticket.num),
          });
        }
      }

      if (
        !skipApplicant &&
        String(applicant?._id) !== authorId &&
        await notifyEmail(applicant, "ticketNewComment")
      ) {
        await enqueue(event, {
          instrument: "email",
          source: "comment",
          commentId: comment._id,
          ticketId: ticket._id,
          recipientUserId: applicant._id,
          to: {
            email: applicant.email,
            applicant: `${applicant.lastName} ${applicant.firstName}`,
          },
          title: `${ticketSubjectTag(ticket.num)} Новый комментарий к Заявке ${ticket.num}`,
          text: `<div>
            <h3>${ticket.isClosed ? "Ответ в закрытую заявку." : "Новый комментарий."}</h3>
            <p>
            К Заявке ${escapeHtml(ticket.num)}, ${escapeHtml(ticket.title)}, добавлен новый комментарий: ${richMail(comment.content)}
            </p>
            <p>Подробнее: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</p>
            ${mailSignatureHtml(prefs)}
            </div>`,
        });
      }

      for (let resp of ticket.responsibles) {
        const user = await User.findById(resp._id);
        if (
          String(user?._id) !== authorId &&
          await notifyEmail(user, "ticketNewComment")
        ) {
          await enqueue(event, {
            instrument: "email",
            commentId: comment._id,
            ticketId: ticket._id,
            recipientUserId: user._id,
            to: {
              email: user.email,
              responsible: `${user.lastName} ${user.firstName}`,
            },
            title: `${ticketSubjectTag(ticket.num)} Новый комментарий к Заявке ${ticket.num}`,
            text: `<div>
                            <h3>${ticket.isClosed ? "Ответ в закрытую заявку." : "Новый комментарий."}</h3>
                            <p>
                            К Заявке ${escapeHtml(ticket.num)}, ${escapeHtml(ticket.title)}, добавлен новый комментарий: ${richMail(comment.content)}
                            </p>
                            <p>Подробнее: ${escapeHtml(process.env.ADDRESS)}/tickets/${escapeHtml(ticket.num)}</p>
                            ${mailSignatureHtml(prefs)}
                            </div>`,
          });
        }
      }

      break;
  }
};

async function deliverWork(event, prefs) {
  const work = event.data;
  const tickets = event.tickets;
  if (!tickets.length) return;
  const ids = tickets.flatMap(ticket => [ticket.applicantId, ...(ticket.responsibles || []).map(person => person._id)]).filter(Boolean);
  const users = await User.find({ _id: { $in: ids } }).lean();
  const current = await Ticket.find({ _id: { $in: tickets.map(ticket => ticket._id) } }).lean();
  const live = new Map(current.map(ticket => [String(ticket._id), ticket]));
  const choices = event.choices ?? {};
  if (!event.choices) {
    for (const user of users) {
      for (const ticket of tickets) {
        if (await recipientCanViewTicket(user, live.get(String(ticket._id)))) {
          choices[String(user._id)] = String(ticket._id);
          break;
        }
      }
    }
    await event.persistChoices(choices);
  }

  const added = work.notifications.lastAction === "new scheduled work";
  const title = added ? "Запланированы работы" : "Изменены запланированные работы";
  const date = new Date(work.planningToStart).toLocaleString("ru", {
    timeZone: resolveTimezone(prefs), month: "long", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const minutes = Math.round((new Date(work.planningToFinish) - new Date(work.planningToStart)) / 60000);
  function rows(ticket) {
    return [["Компания", ticket.company?.alias || "—"], ["Специалист", personName(work.executor) || "—"],
      ["Тип", work.visitRequired ? "Выезд" : "Удалённо"], ["Начало", date],
      ["Ожидаемая длительность", `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")} ч.`]];
  }
  function telegram(linked, to, recipient) {
    const values = rows(linked[0]);
    const numbers = linked.map(ticket => ticket.num);
    const content = { emoji: "🛠", event: title, tickets: numbers };
    return enqueue(event, {
      instrument: "telegram", to, workId: work._id, ...(recipient && { recipientUserId: recipient._id, ticketId: linked[0]._id }),
      text: worksEvent({ ...content, lines: values.map(([label, value]) => `${label}: ${escapeHtml(value)}`) }),
      richMessage: worksBlocks({ ...content, rows: values }), replyMarkup: worksButtons(numbers),
    });
  }
  if (prefs.notify?.byTelegram?.sendToGroup && prefs.notify.byTelegram.isActive) {
    await telegram(tickets, groupChatTo(prefs));
  }
  const byId = new Map(tickets.map(ticket => [String(ticket._id), ticket]));
  for (const user of users) {
    const chosen = choices[String(user._id)];
    const ticket = byId.get(chosen);
    if (!ticket || !(await recipientCanViewTicket(user, live.get(chosen)))) continue;
    const { notifyTg, notifyEmail } = channelGates(prefs, live.get(chosen));
    await notifyWorksEvent({ work, ticket, user, prefs, dateText: date, event });
    if (await notifyTg(user, "scheduledWorks")) await telegram([ticket], { chatId: user.telegramBot.chatId }, user);
    if (await notifyEmail(user, "scheduledWorks")) {
      const url = ticketUrl(ticket.num);
      const link = url ? `<a href="${escapeAttribute(url)}">Заявка ${ticket.num}</a>` : `Заявка ${ticket.num}`;
      await enqueue(event, { instrument: "email", recipientUserId: user._id, ticketId: ticket._id, workId: work._id,
        to: { email: user.email }, title: `${title} по заявке ${ticket.num}`,
        text: `<div><h3>${title}</h3><p>${link}</p><ul>${rows(ticket).map(([label, value]) =>
          `<li>${label}: <b>${escapeHtml(value)}</b></li>`).join("")}</ul>${mailSignatureHtml(prefs)}</div>`,
      });
    }
  }
}

exports.createTicketNotifications = async () => {
  const prefs = await Preferences.findOne({});
  const cutoff = new Date(Date.now() - SPEECH_PENDING_TTL_MS);
  await drainEvents(Ticket, (event, source) => deliverTicket(event, source, prefs), { $and: [{ $or: [
    { "aiSpeech.status": { $ne: "pending" } }, { "aiSpeech.startedAt": { $lt: cutoff } }, { "aiSpeech.startedAt": null },
  ] }] });
};
exports.createCommentNotifications = async () => {
  const prefs = await Preferences.findOne({});
  await drainEvents(Comment, event => deliverComment(event, prefs));
};
exports.createScheduledWorkNotifications = async () => {
  const prefs = await Preferences.findOne({});
  await drainEvents(Work, event => deliverWork(event, prefs));
};
