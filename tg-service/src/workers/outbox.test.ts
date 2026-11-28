import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot } from "grammy";
import type { DeliveryOutcome } from "../api/types.ts";

test("429 defers the untouched batch and the next pull, including after restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hd-tg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  Object.assign(process.env, { TG_TOKEN: "test", TG_API_TOKEN: "test", BACKEND_URL: "http://backend", TG_DB_PATH: join(dir, "worker.db") });
  const { openDatabase, closeDatabase } = await import("../store/db.ts");
  const { runOutboxCycle } = await import("./outbox.ts");
  openDatabase();
  t.after(closeDatabase);
  const bot = new Bot("test");
  let sends = 0;
  bot.api.config.use(async () => {
    sends++;
    return { ok: false, error_code: 429, description: "slow down", parameters: { retry_after: 90 } };
  });
  let pulls = 0;
  let results: DeliveryOutcome[] = [];
  t.mock.method(globalThis, "fetch", async (_url: Parameters<typeof fetch>[0], options?: RequestInit) => {
    if (options?.method === "POST" && typeof options.body === "string") {
      results = JSON.parse(options.body).results;
      return Response.json({});
    }
    pulls++;
    return Response.json({ leaseId: "lease", leaseExpiresAt: new Date(Date.now() + 120000), notifications: [
      { id: "a", chatId: "1", text: "first" }, { id: "b", chatId: "2", text: "second" },
    ] });
  });
  await runOutboxCycle(bot);
  const [first, second] = results;
  assert.ok(first?.status === "retryable" && first.retryAt);
  assert.ok(second?.status === "deferred");
  const deadline = first.retryAt;
  assert.ok(Date.parse(deadline) > Date.now() + 89000);
  assert.equal(second.retryAt, deadline);
  closeDatabase();
  openDatabase();
  await runOutboxCycle(bot);
  assert.equal(pulls, 1);
  assert.equal(sends, 1);
});
