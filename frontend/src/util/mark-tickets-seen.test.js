import assert from "node:assert/strict";
import { test } from "node:test";
import { markTicketsSeen } from "./mark-tickets-seen.js";

test("bulk read commits complete batches, surfaces a failed batch and retries remaining unread rows", async () => {
  const unread = new Set(Array.from({ length: 1207 }, (_, i) => String(i)));
  const batches = [];
  const send = async (batch) => {
    batches.push(batch.length);
    if (batches.length === 2) throw new Error("offline");
    for (const id of batch) unread.delete(id);
    return { count: batch.length };
  };
  await assert.rejects(markTicketsSeen([...unread], send), /offline/);
  assert.equal(unread.size, 707);
  await markTicketsSeen([...unread], send);
  assert.deepEqual(batches, [500, 500, 500, 207]);
  assert.equal(unread.size, 0);
});

test("an incomplete acknowledgment cannot complete the unread queue", async () => {
  await assert.rejects(markTicketsSeen(["a", "b"], async () => ({ count: 1 })), /Incomplete/);
});
