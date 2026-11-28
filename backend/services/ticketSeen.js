/**
 * «Видел ли человек заявку»: движение заявки и личный водяной знак.
 *
 * Непрочитанное считается из двух вещей, и обе живут здесь:
 *   • `ticket.activity {at, by}` — когда и кто последний раз ДВИГАЛ заявку
 *     (событие жизненного цикла или комментарий). Ставит хук `pre("save")`
 *     заявки по предикату `shouldBumpActivity` и хук комментария; ни один из
 *     двух десятков контроллеров об этом не знает.
 *   • `TicketRead {userId, ticketId, seenAt}` — когда человек последний раз
 *     открывал заявку. Ставит страница заявки (`POST /tickets/:num/seen`) и
 *     сервер после действий, при которых человек заявку не открывает
 *     (массовые действия из списка, свой комментарий).
 *
 * Почему не `updatedAt`: его бумкает любое машинное касание — ИИ, крон
 * уведомлений, мониторинг (см. services/ticketActivity.js). Почему не хроника
 * (`TicketLog`): у её записей нет идентификатора автора, а «своё движение —
 * не новое» без автора не выразить.
 *
 * Модели подключаются внутри функций: предикат чистый и тестируется без базы.
 */

/**
 * Считать ли сохранение заявки движением.
 *
 * Каждое событие жизненного цикла переприсваивает `ticket.notifications =
 * { lastAction, pending: true }` целиком — это и есть признак. Крон
 * уведомлений сохраняет ту же заявку, снимая `pending` (и ставя защёлки
 * `isNotified`), и движением это быть не должно. Повтор того же действия
 * (обработана дважды подряд) меняет только `pending` с false на true — тоже
 * движение.
 */
const shouldBumpActivity = (doc) => {
  if (doc.isNew) return true;
  if (doc.isModified("notifications.lastAction")) return true;
  return (
    doc.isModified("notifications.pending") &&
    doc.notifications?.pending === true
  );
};



const TicketRead = () => require("@/models/ticketRead");


/**
 * Водяной знак ДВИГАЕТСЯ ТОЛЬКО ВПЕРЁД (`$max`): «прочитать все» в колокольчике
 * ставит знак на время уведомления, и он не должен откатить знак того, кто
 * заявку с тех пор уже открывал.
 */
const seenUpdate = (at) => ({ $max: { seenAt: at } });

/** Отметить несколько заявок просмотренными (массовые действия, «Отметить прочитанными»). */
const markSeen = async (userId, ticketIds, at = new Date()) => {
  const ids = [...new Set((ticketIds || []).map((id) => String(id)))];
  if (!ids.length) return 0;
  await TicketRead().bulkWrite(
    ids.map((ticketId) => ({
      updateOne: {
        filter: { userId, ticketId },
        update: seenUpdate(at),
        upsert: true,
      },
    })),
    { ordered: false },
  );
  return ids.length;
};

/**
 * Прочитанные уведомления → водяные знаки их заявок: на время последнего
 * прочитанного уведомления о каждой. Движение заявки ПОСЛЕ него остаётся
 * непрочитанным. Уведомления без заявки (отсутствия, отчёты) не в счёт.
 *
 * @param {{ ticketId?: unknown, createdAt: string | Date }[]} items
 * @returns {Map<string, Date>}
 */
const latestByTicket = (items) => {
  const latest = new Map();
  for (const item of items || []) {
    if (!item?.ticketId) continue;
    const key = String(item.ticketId);
    const at = new Date(item.eventAt ?? item.createdAt);
    if (!latest.has(key) || latest.get(key) < at) latest.set(key, at);
  }
  return latest;
};

/**
 * Отметить одну заявку просмотренной; возвращает прежний водяной знак — по
 * нему хроника проводит черту «Новые». Первое открытие могут сделать два
 * запроса одновременно (монтирование страницы и опрос) — второй упрётся в
 * уникальный индекс, поэтому одна повторная попытка.
 */
const markTicketSeen = async (userId, ticketId, at = new Date()) => {
  const attempt = () =>
    TicketRead()
      .findOneAndUpdate({ userId, ticketId }, seenUpdate(at), {
        upsert: true,
        new: false,
      })
      .lean();
  let previous;
  try {
    previous = await attempt();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    previous = await attempt();
  }
  return { seenAt: at, previousSeenAt: previous?.seenAt ?? null };
};

module.exports = { shouldBumpActivity, latestByTicket, markSeen, markTicketSeen };
