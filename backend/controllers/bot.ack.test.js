require("module-alias/register");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const sift = require("sift").default;
const Notification = require("@/models/notification");
const controller = require("./bot");

test("only live claims settle once, and deferral preserves the attempt budget", async (t) => {
  const id = "64f600000000000000000001";
  const row = { _id: id, instrument: "telegram", leaseId: "live", leaseUntil: new Date(Date.now() + 60000), attemptsCounter: 2, sent: false, failed: false };
  const deadline = new Date(Date.now() + 600000).toISOString();
  t.mock.method(Notification, "findOne", async () => null);
  t.mock.method(Notification, "findOneAndUpdate", async (filter, update) => {
    if (!sift(filter)(row)) return null;
    const fields = update[0].$set;
    assert.equal(fields.attemptsCounter, "$attemptsCounter");
    assert.equal(+fields.nextAttemptAt, +new Date(deadline));
    assert.equal(fields.failed, false);
    Object.assign(row, { leaseId: fields.leaseId, leaseUntil: fields.leaseUntil });
    return row;
  });
  async function ack(leaseId) {
    let payload;
    await controller.outboxAck({ body: { leaseId, results: [{ id, status: "deferred", retryAt: deadline, reason: "rate limit" }] } },
      { status() { return this; }, json(value) { payload = value; } }, (error) => { throw error; });
    return payload;
  }
  assert.deepEqual(await ack("old"), { applied: 0, ignored: 1 });
  row.leaseUntil = new Date(Date.now() - 1);
  assert.deepEqual(await ack("live"), { applied: 0, ignored: 1 });
  row.leaseUntil = new Date(Date.now() + 60000);
  assert.deepEqual(await ack("live"), { applied: 1, ignored: 0 });
  assert.deepEqual(await ack("live"), { applied: 0, ignored: 1 });
});

test("pull honors the persisted retry deadline after restart and accepts rows without a deadline", async (t) => {
  const access = require("@/services/notifications/deliveryAccess");
  t.mock.method(access, "personalDeliveryAllowed", async () => true);
  const eligible = { instrument: "telegram", sent: false, failed: false, attemptsCounter: 1 };
  const rows = [
    { ...eligible, _id: "future", nextAttemptAt: new Date(Date.now() + 60000) },
    { ...eligible, _id: "ready", nextAttemptAt: new Date(Date.now() - 1) },
    { ...eligible, _id: "old" },
  ];
  t.mock.method(Notification, "findOneAndUpdate", async (filter, update) => {
    const row = rows.find(sift(filter));
    if (row) Object.assign(row, update.$set);
    return row;
  });
  let payload;
  await controller.outboxPull({ query: {} },
    { status() { return this; }, json(value) { payload = value; } }, (error) => { throw error; });
  assert.deepEqual(payload.notifications.map((item) => item.id), ["ready", "old"]);
});

test("attempted and legacy results consume one attempt and retryable failures stop at the cap", async (t) => {
  const id = "64f600000000000000000001";
  const { NOTIFY_MAX_ATTEMPTS } = require("@/utils/retryPolicy");
  const cases = [
    [{ status: "retryable", reason: "$provider error" }, false, false],
    [{ status: "permanent" }, false, true],
    [{ status: "sent" }, true, false],
    [{ ok: true }, true, false],
    [{ ok: false, retryable: false }, false, true],
  ];
  let fields;
  t.mock.method(Notification, "findOneAndUpdate", async (_filter, update) => {
    [ { $set: fields } ] = update;
    return { sent: fields.sent, failed: fields.failed === true };
  });
  for (const [outcome, sent, failed] of cases) {
    let payload;
    await controller.outboxAck({ body: { leaseId: "lease", results: [{ ...outcome, id }] } },
      { status() { return this; }, json(value) { payload = value; } }, (error) => { throw error; });
    assert.deepEqual(payload, { applied: 1, ignored: 0 });
    assert.deepEqual(fields.attemptsCounter, { $add: [{ $ifNull: ["$attemptsCounter", 0] }, 1] });
    assert.equal(fields.sent, sent);
    if (outcome.status === "retryable") {
      assert.deepEqual(fields.failed, { $gte: [fields.attemptsCounter, NOTIFY_MAX_ATTEMPTS] });
      assert.deepEqual(fields.failureReason, { $literal: outcome.reason });
      assert.ok(fields.nextAttemptAt > new Date());
    } else {
      assert.equal(fields.failed, failed);
    }
  }
});
