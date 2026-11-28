const { AppError } = require("@/middleware/errorHandling");
const { parseCategories } = require("@/services/notificationCategories");
const { markSeen, markTicketSeen } = require("@/services/ticketSeen");
const { page, summaryFor, markInboxRead } = require("@/services/notifications/inbox");

/**
 * Колокольчик: уведомления «в приложении» текущего человека.
 *
 * Прав не нужно — каждый читает и правит только своё: все запросы отсечены
 * `req.auth.userId`. Заявочные ручки «просмотрено» живут в маршрутах заявок и
 * проходят их проверку доступа (`req.ticket` / `req.tickets`).
 */

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

/**
 * GET /notifications?before=&limit=&category= — новые сверху, курсор по
 * createdAt. `category` — фасет панели (через запятую): лента постранична,
 * поэтому фильтрует сервер, иначе «Показать ещё» привозило бы чужой вид.
 */
exports.list = async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit) || DEFAULT_LIMIT, MAX_LIMIT);
    const [feed, summary] = await Promise.all([
      page(req.auth, parseCategories(req.query.category), req.query.before, limit),
      summaryFor(req.auth),
    ]);
    res.status(200).json({ ...feed, ...summary });
  } catch (error) {
    next(new AppError("Failed to fetch notifications", 500, true, error));
  }
};

/**
 * Счётчик, непрочитанное по категориям (числа у чипов панели) и время
 * последнего уведомления — всё, что нужно колокольчику. Его приносит пульс
 * (controllers/pulse.js), когда входящие человека изменились.
 */
exports.summaryFor = summaryFor;

/** GET /notifications/summary */
exports.summary = async (req, res, next) => {
  try {
    res.status(200).json(await summaryFor(req.auth));
  } catch (error) {
    next(new AppError("Failed to fetch notifications summary", 500, true, error));
  }
};

/**
 * POST /notifications/read { ids? | all? (+ categories?) | ticketId? } —
 * `categories` с `all`: «прочитать все» при включённом фасете читает только
 * показанный вид.
 */
exports.read = async (req, res, next) => {
  try {
    const { ids, all, ticketId, categories, cutoff } = req.body;
    const updated = await markInboxRead(req.auth, {
      ids, cutoff,
      all: all === true || all === "true",
      ticketId,
      categories: Array.isArray(categories) && categories.length
        ? categories
        : undefined,
    });
    res.status(200).json({ updated, ...await summaryFor(req.auth) });
  } catch (error) {
    next(new AppError("Failed to mark notifications read", 500, true, error));
  }
};

/**
 * POST /tickets/:ticketNum/seen — заявку открыли: водяной знак и её
 * уведомления прочитаны. Возвращает прежний знак — по нему хроника проводит
 * черту «Новые».
 */
exports.markTicketSeen = async (req, res, next) => {
  try {
    const { userId } = req.auth;
    // Заявку уже подняла и проверила `requireTicketAccess`
    const ticket = req.ticket;
    const { seenAt, previousSeenAt } = await markTicketSeen(userId, ticket._id);
    await markInboxRead(req.auth, { ticketId: ticket._id });
    res.status(200).json({
      seenAt,
      previousSeenAt,
      unreadCount: (await summaryFor(req.auth)).unreadCount,
    });
  } catch (error) {
    next(
      new AppError(
        `Failed to mark ticket ${req.params.ticketNum} seen`,
        500,
        true,
        error,
      ),
    );
  }
};

/** POST /tickets/seen { ids } — «Отметить прочитанными» из очереди «Непрочитанные» */
exports.markTicketsSeen = async (req, res, next) => {
  try {
    const { userId } = req.auth;
    // Заявки уже подняла и проверила `requireTicketsAccess`
    const ids = (req.tickets || []).map((ticket) => ticket._id);
    const seenAt = new Date();
    const count = await markSeen(userId, ids, seenAt);
    await markInboxRead(req.auth, { ticketIds: ids });
    res.status(200).json({
      seenAt,
      count,
      unreadCount: (await summaryFor(req.auth)).unreadCount,
    });
  } catch (error) {
    next(new AppError("Failed to mark tickets seen", 500, true, error));
  }
};
