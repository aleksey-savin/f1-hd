require("module-alias/register");
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const sift = require("sift").default;
const { worksEvent } = require("../telegramMessage");
const permissions = require("../permissions");
const User = require("../../models/user");
const { Ticket } = require("../../models/ticket");
const { personalDeliveryAllowed, recipientCanViewTicket } = require("./deliveryAccess");
mongoose.set("bufferCommands", false);

const oid = () => new mongoose.Types.ObjectId();
function fixture(t) {
  const company = oid();
  const user = { _id: oid(), email: "person@example.org", isEndUser: false, responsibleForCompanies: [{ id: company }], telegramBot: { isActive: true, chatId: "123" } };
  const users = [user];
  const rights = new Set(["manage", "readCompanies"]);
  const tickets = [{ _id: oid(), num: 55, company: { _id: company } }, { _id: oid(), num: 56, createdBy: user._id }];
  t.mock.method(permissions, "canFor", async () => (request) => request.ticket.every((action) => rights.has(action)));
  t.mock.method(User, "find", async (filter) => users.filter(sift(filter)));
  t.mock.method(Ticket, "exists", async (filter) => tickets.find(sift(filter)));
  t.mock.method(Ticket, "countDocuments", async (filter) => tickets.filter(sift(filter)).length);
  return { user, users, rights, tickets };
}

test("queued managers retain both permission and ticket scope, including their own tickets", async (t) => {
  const { user, rights, tickets } = fixture(t);
  const notice = { instrument: "email", to: { email: user.email, manager: "Manager" }, ticketId: tickets[0]._id };
  assert.equal(await personalDeliveryAllowed(notice), true);
  assert.equal(await recipientCanViewTicket(user, tickets[0]), true);
  rights.delete("readCompanies");
  assert.equal(await personalDeliveryAllowed(notice), false);
  assert.equal(await recipientCanViewTicket(user, tickets[0]), false);
  notice.ticketId = tickets[1]._id;
  assert.equal(await personalDeliveryAllowed(notice), true);
  rights.delete("manage");
  assert.equal(await personalDeliveryAllowed(notice), false);
});

test("legacy personal work in every deployed format requires access to all listed tickets", async (t) => {
  const { user, tickets } = fixture(t);
  const notices = [
    { instrument: "email", to: { email: user.email }, title: "Запланированы работы по заявкам 55, ,56" },
    { instrument: "telegram", to: { chatId: "123" }, text: worksEvent({ emoji: "🛠", event: "Изменены запланированные работы", tickets: [55, 56] }) },
    { instrument: "telegram", to: { chatId: "123" }, text: "<b>Обновлены данные запланированных работ по заявкам 55, ,56</b>\nКомпания: Пример" },
  ];
  for (const notice of notices) assert.equal(await personalDeliveryAllowed(notice), true);
  tickets.pop();
  for (const notice of notices) assert.equal(await personalDeliveryAllowed(notice), false);
  assert.equal(await personalDeliveryAllowed({ ...notices[0], title: "Запланированы работы" }), false);
  assert.equal(await personalDeliveryAllowed({ ...notices[1], to: { chatId: "team", globalChat: true } }), true);
});

test("only a unique active destination receives a personal notice, and sandbox uses the original email", async (t) => {
  const { user, users } = fixture(t);
  const notice = { instrument: "telegram", to: { chatId: "123" } };
  users.unshift({ ...user, _id: oid(), deletedAt: new Date() });
  assert.equal(await personalDeliveryAllowed(notice), true);
  users.push({ ...user, _id: oid() });
  assert.equal(await personalDeliveryAllowed(notice), false);
  users.pop();
  const email = { instrument: "email", recipientUserId: user._id, intendedEmail: user.email, to: { email: "sandbox@example.org" } };
  assert.equal(await personalDeliveryAllowed(email), true);
  assert.equal(await personalDeliveryAllowed({ ...email, recipientUserId: oid() }), false);
  for (const patch of [{ isServiceAccount: true }, { banned: true }, { banned: true, banExpires: new Date(Date.now() + 10000) }, { deletedAt: new Date() }]) {
    Object.assign(user, patch);
    assert.equal(await personalDeliveryAllowed(email), false);
    for (const key of Object.keys(patch)) delete user[key];
  }
  user.banned = true;
  user.banExpires = new Date(Date.now() - 1000);
  assert.equal(await personalDeliveryAllowed(email), true);
});
