/**
 * Основания отказать учётной записи — общие для всех каналов: браузер
 * (middleware/attachSession), Telegram (services/telegramActor) и ответ
 * письмом в заявку (services/mail/replyRouting). Правило одно, чтобы ни один
 * канал не пускал тех, кого не пускает браузер.
 *
 * Модуль нарочно без зависимостей — ни моделей, ни better-auth: его берут и
 * чистые модули. services/authBan и services/authContext отдают эти функции
 * дальше, вызовы по проекту не менялись.
 */

/** Удаление действует всегда; обычное отключение — пока не вышел срок. */
const isBanned = (user) =>
  Boolean(user?.deletedAt) || (Boolean(user?.banned) &&
  !(user.banExpires && new Date(user.banExpires).getTime() <= Date.now()));

/**
 * Основания отказать, общие для всех способов входа.
 *
 * `company.isActive` остаётся отдельной проверкой: у better-auth нет понятия
 * «организация отключила сотрудника», это прикладное правило (см. комментарий в
 * `middleware/attachSession`).
 *
 * `banned` читается через `isBanned`, а не напрямую: отключение со сроком после
 * срока не действует (см. `services/authBan`).
 */
const isDeniedAccount = (user) =>
  Boolean(
    isBanned(user) || user.company?.isActive === false || user.isServiceAccount,
  );

const activeRecipientFilter = (now = new Date()) => ({
  deletedAt: null, isServiceAccount: { $ne: true }, "company.isActive": { $ne: false },
  $or: [{ banned: { $ne: true } }, { banExpires: { $lte: now, $ne: null } }],
});

module.exports = { isBanned, isDeniedAccount, activeRecipientFilter };
