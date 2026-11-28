const { isDeniedAccount } = require("../accountDenial");
const { ticketInScope, ticketListFilter } = require("../ticketScope");

const eligibleRecipient = (user) => Boolean(user) && !isDeniedAccount(user);
const recipientAuth = async (user) => ({
  userId: String(user._id), user, isEndUser: user.isEndUser !== false,
  can: await require("../permissions").canFor(user),
});
async function recipientCanViewTicket(user, ticket) {
  return eligibleRecipient(user) && ticketInScope(ticket, await recipientAuth(user));
}

// Old work queue rows lost their workId under the old schema. Only the canonical
// subject/header represents the complete list; arbitrary links in a body do not.
function legacyWorkNumbers(notification) {
  const telegram = notification.instrument === "telegram";
  const firstLine = telegram ? (notification.text || "").split("\n")[0] : notification.title || "";
  const header = telegram ? firstLine.replace(/^🛠\s*/, "").replace(/^<b>/, "").replace(/<\/b>/, "") : firstLine;
  if (!/^(?:Запланированы работы|Изменены запланированные работы|Обновлены данные запланированных работ)(?:\s|$)/.test(header)) return null;
  // Both older HTML headings and email subjects used array interpolation,
  // which produced an additional comma between ticket numbers.
  const list = header.match(/ по заявк(?:е|ам) (\d+(?:[ ,]+\d+)*)$/)?.[1]
    ?? header.match(/ · (#ticket_\d+(?: #ticket_\d+)*)$/)?.[1];
  if (!list) return [];
  return [...new Set(list.match(/\d+/g).map(Number))];
}

async function personalDeliveryAllowed(notification) {
  const to = notification.to || {};
  const telegram = notification.instrument === "telegram";
  if (telegram && (to.globalChat || to.companyChat)) return true;
  const nums = notification.ticketId ? null : legacyWorkNumbers(notification);
  const destination = telegram ? to.chatId : notification.intendedEmail || to.email;
  if (!destination) return false;
  const User = require("../../models/user");
  if (!telegram && !notification.ticketId && !notification.recipientUserId && !notification.workId &&
      nums === null && to.applicant == null && to.responsible == null && to.manager == null) {
    // External correspondence and transactional mail can have no current HD
    // recipient. Preserve their previous service/deleted-account guard.
    const account = await User.findOne({ email: destination }).select("isServiceAccount deletedAt");
    return !account?.isServiceAccount && !account?.deletedAt;
  }
  const filter = telegram ? { "telegramBot.chatId": String(destination), "telegramBot.isActive": true } : { email: destination };
  if (notification.recipientUserId) filter._id = notification.recipientUserId;
  const users = (await User.find(filter)).filter(eligibleRecipient);
  if (users.length !== 1) return false;
  const [user] = users;
  if (!notification.ticketId && !notification.workId && nums === null) return true;
  const auth = await recipientAuth(user);
  if (to.manager != null && !auth.can({ ticket: ["manage"] })) return false;
  const { Ticket } = require("../../models/ticket");
  const scope = ticketListFilter(auth);
  if (notification.ticketId) return Boolean(await Ticket.exists({ _id: notification.ticketId, ...scope }));
  return Boolean(nums?.length) && (await Ticket.countDocuments({ num: { $in: nums }, ...scope })) === nums.length;
}

module.exports = { eligibleRecipient, recipientCanViewTicket, personalDeliveryAllowed, legacyWorkNumbers };
