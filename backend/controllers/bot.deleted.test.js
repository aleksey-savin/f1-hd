require("module-alias/register");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Notification = require("@/models/notification");
const deliveryAccess = require("@/services/notifications/deliveryAccess");
const controller = require("./bot");

test("Telegram outbox drops queued personal messages after their account is deleted", async () => {
  const old = { claim: Notification.findOneAndUpdate, update: Notification.updateOne, allowed: deliveryAccess.personalDeliveryAllowed };
  const notice = { _id: "notice", to: { chatId: "123", applicant: "Former employee" }, sent: false, failed: false };
  let seen = false;
  let sent;
  try {
    Notification.findOneAndUpdate = async () => seen ? null : (seen = true, notice);
    Notification.updateOne = async (_query, patch) => Object.assign(notice, patch.$set);
    deliveryAccess.personalDeliveryAllowed = async () => false;
    await controller.outboxPull({ query: {} }, { status() { return this; }, json(payload) { sent = payload; } }, (error) => { throw error; });
    assert.deepEqual(sent.notifications, []);
    assert.equal(notice.failed, true);
    assert.equal(notice.failureReason, "recipient-access-denied");
  } finally { Notification.findOneAndUpdate = old.claim; Notification.updateOne = old.update; deliveryAccess.personalDeliveryAllowed = old.allowed; }
});
