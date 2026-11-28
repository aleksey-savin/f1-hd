require("module-alias/register");
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Inbox = require("../../models/inAppNotification");
const TicketRead = require("../../models/ticketRead");
const { page, cursorFor, beforeFilter, summaryFor, markInboxRead, removeTicketNotifications } = require("./inbox");
const oid = () => new mongoose.Types.ObjectId();

test("equal timestamp cursor uses the descending ID as its tie breaker", () => {
  const row = { _id: oid(), createdAt: new Date() };
  assert.deepEqual(beforeFilter(cursorFor(row)), { $or: [
    { createdAt: { $lt: row.createdAt } }, { createdAt: row.createdAt, _id: { $lt: row._id } },
  ] });
  assert.deepEqual(beforeFilter(row.createdAt.toISOString()), { createdAt: { $lt: row.createdAt } });
});

test("an interrupted read preserves unread rows and retries the same event watermark", async t => {
  const auth = { userId: oid(), can: () => false };
  const row = { _id: oid(), ticketId: oid(), eventAt: new Date(1000), createdAt: new Date(5000) };
  t.mock.method(Inbox, "aggregate", async () => [row]);
  const watermarks = t.mock.method(TicketRead, "bulkWrite", async () => {});
  let fail = true;
  t.mock.method(Inbox, "updateMany", async filter => {
    assert.deepEqual(filter, { userId: auth.userId, readAt: null, _id: { $in: [row._id] } });
    assert.ok(watermarks.mock.callCount());
    if (fail) throw new Error("connection lost");
    return { modifiedCount: 1 };
  });
  const options = { all: true, cutoff: new Date(10000) };
  await assert.rejects(markInboxRead(auth, options), /connection lost/);
  fail = false;
  assert.equal(await markInboxRead(auth, options), 1);
  for (const call of watermarks.mock.calls) assert.deepEqual(call.arguments[0][0].updateOne.update, { $max: { seenAt: row.eventAt } });
});

test("MongoDB applies ticket access to bell pages, counts, legacy work and cutoff reads", { skip: !process.env.NOTIFICATION_TEST_MONGO_PORT }, async t => {
  const dbName = "notification_fixture_" + oid();
  await mongoose.connect("mongodb://127.0.0.1:" + Number(process.env.NOTIFICATION_TEST_MONGO_PORT), { dbName });
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  const auth = { userId: oid(), can: () => false };
  const ticket = { _id: oid(), num: 100, createdBy: auth.userId };
  const foreign = { _id: oid(), num: 200, createdBy: oid() };
  const tickets = mongoose.connection.collection("tickets");
  await tickets.insertMany([ticket, foreign]);
  const base = { userId: auth.userId, category: "scheduledWorks", kind: "workAdded", createdAt: new Date(4000), readAt: null };
  const rows = [
    { ticketId: ticket._id, eventAt: new Date(2000) }, { ticketNum: 100 }, { ticketId: foreign._id, ticketNum: 100 },
    { ticketNum: 200 }, {}, { category: "reportDecision", kind: "reportDecision" },
    { ticketId: ticket._id, createdAt: new Date(8000) },
  ].map(row => ({ ...base, ...row, _id: oid() }));
  await Inbox.collection.insertMany(rows);
  assert.equal((await summaryFor(auth)).unreadCount, 4);
  let cursor = null;
  const ids = [];
  do {
    const result = await page(auth, null, cursor, 1);
    ids.push(...result.items.map(row => String(row._id)));
    cursor = result.nextBefore;
  } while (cursor);
  assert.deepEqual(new Set(ids), new Set([0, 1, 5, 6].map(i => String(rows[i]._id))));
  assert.equal(await markInboxRead(auth, { all: true, cutoff: new Date(5000), categories: ["scheduledWorks"] }), 2);
  assert.equal(+(await TicketRead.findOne({ ticketId: ticket._id })).seenAt, 4000);
  assert.equal((await summaryFor(auth)).unreadCount, 2);
  await tickets.updateOne({ _id: ticket._id }, { $set: { createdBy: oid() } });
  assert.equal((await summaryFor(auth)).unreadCount, 1);
  await removeTicketNotifications(ticket);
  assert.equal(await TicketRead.countDocuments({ ticketId: ticket._id }), 0);
  assert.equal(await Inbox.countDocuments({ ticketId: ticket._id }), 0);
  assert.equal(await Inbox.countDocuments({ ticketNum: 100, ticketId: null }), 0);
});
