/**
 * НЕ каталог прав — он приезжает с сервера.
 *
 * Подписи к правам живут в `backend/auth/access.js`, рядом с самим словарём, и
 * приходят на клиент в `/api/me` (`permissionCatalogue`). Здесь их больше нет
 * намеренно: пока список был копией, копия расходилась. Право
 * `finances.readGlobalReport` звалось «Отчёты по оказанным услугам» в форме
 * роли, «Финансы · отчёты по оказанным услугам» в фильтре каталога, «Просмотр
 * общего финансового отчёта» в отказе — и ни одно из трёх не совпадало с
 * остальными. `canApproveWorkReports` при этом не попал в список вовсе, и
 * выдать его из формы было нельзя ни одной роли.
 *
 * Каталог читается хуком `usePermissionCatalogue()` (`store/permission-catalogue`).
 * Здесь остались только справочники формы пользователя, к правам отношения не
 * имеющие.
 */

// Категории уведомлений — имя ключа едино для notify.byTelegram / notify.byEmail
// и prefs.notify.personal (см. middleware/notifications.js).
export const NOTIFY_EVENTS = [
  { key: "newTicket", label: "Новая заявка" },
  { key: "respStateUpdate", label: "Изменение статуса ответственного", staffOnly: true },
  { key: "ticketStateUpdate", label: "Изменение статуса заявки" },
  { key: "ticketDeadlineUpdate", label: "Изменения срока выполнения" },
  { key: "ticketNewComment", label: "Новые комментарии к заявке" },
  { key: "scheduledWorks", label: "Запланированные работы" },
  { key: "absenceRequest", label: "Запрос на отсутствие", staffOnly: true, rights: ["schedule.approve"], personalDefault: true },
  { key: "absenceDecision", label: "Решение по отсутствию", staffOnly: true, personalDefault: true },
  { key: "reportApproval", label: "Отчёт на согласование", module: "finances", personalDefault: true },
  { key: "reportDecision", label: "Решение по отчёту", module: "finances", staffOnly: true, personalDefault: true },
  {
    key: "mikrotikChange", label: "Запросы ИИ-агентов по Mikrotik", module: "mikrotik", staffOnly: true,
    alwaysInApp: true, globalDefault: true, personalDefault: true,
    hint: "Telegram и почту можно выключить. Колокольчик и блок на главной работают всегда.",
  },
  {
    key: "inventoryChange", label: "Предложения ИИ-агента по технике", module: "inventory", staffOnly: true,
    alwaysInApp: true, globalDefault: true, personalDefault: true,
    hint: "Запрос на утверждение всегда приходит в Telegram. Итоги в Telegram и почту можно выключить. Колокольчик работает всегда.",
  },
  {
    key: "conversationMessage", label: "Диалоги и каналы связи", module: "messaging", staffOnly: true,
    inAppOnly: true, globalDefault: true, anyRight: ["conversation.read", "conversation.readAll", "settings.manage"],
  },
  {
    key: "userReview", label: "Проверка пользователей", staffOnly: true,
    rights: ["userReview.read", "userReview.manage", "user.manage"],
    inAppOnly: true, globalDefault: true,
  },
];

export const globalNotifyEnabled = (personal, event) =>
  personal?.[event.key] ?? Boolean(event.globalDefault);

export const notifyEventsFor = ({ personal, modules, isEndUser, hasAction }) =>
  NOTIFY_EVENTS.filter((event) =>
    globalNotifyEnabled(personal, event) &&
    (!event.module || modules?.[event.module]?.isActive) &&
    (!event.staffOnly || !isEndUser) &&
    (!event.rights || event.rights.every(hasAction)) &&
    (!event.anyRight || event.anyRight.some(hasAction))
  );

export function notifyValue(notify, channel, event, newUser = false) {
  if (event.inAppOnly && channel !== "inApp") return false;
  if (event.alwaysInApp && channel === "inApp") return true;
  return notify?.[channel]?.[event.key] ?? (newUser || channel === "inApp" || Boolean(event.personalDefault));
}

export const editableNotify = (event, channel) =>
  !(event.inAppOnly && channel !== "inApp") && !(event.alwaysInApp && channel === "inApp");

// Каналы личных уведомлений — порядок колонок матрицы «событие × канал» в
// «Моём аккаунте», форме и карточке. Ключ — поле в user.notify; «в
// приложении» первым: он работает всегда, без бота и почты
export const NOTIFY_CHANNELS = [
  { key: "inApp", label: "Приложение" },
  { key: "byTelegram", label: "Telegram" },
  { key: "byEmail", label: "E-mail" },
];

/**
 * Как ведётся рабочее время сотрудника. Отдельно от типа аккаунта: тип
 * отвечает «кто это», а режим — «управляем ли мы его временем».
 */
export const WORK_TIME_MODES = [
  { value: "scheduled", label: "По графику" },
  { value: "free", label: "Свободный" },
  { value: "none", label: "Не ведётся" },
];

// Тип аккаунта — один сегмент вместо трёх независимых флагов.
export const ACCOUNT_KINDS = [
  { value: "staff", label: "Сотрудник" },
  { value: "client", label: "Клиент" },
  { value: "service", label: "Служебный" },
];

export const kindOfUser = (user) =>
  user?.isServiceAccount
    ? "service"
    : (user?.isEndUser ?? true)
      ? "client"
      : "staff";

// Обратное преобразование сегмента в флаги модели.
export const kindToFlags = (kind, { isCloudTelephony = false } = {}) => ({
  isEndUser: kind === "client",
  isServiceAccount: kind === "service",
  isCloudTelephony: kind === "service" ? !!isCloudTelephony : false,
});
