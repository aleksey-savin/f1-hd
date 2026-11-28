import assert from "node:assert/strict";
import { test } from "node:test";
import { Bot } from "grammy";

test("an idle queue proves backend contact only and successful polling proves Telegram contact", async (t) => {
  Object.assign(process.env, { TG_TOKEN: "test", TG_API_TOKEN: "test", BACKEND_URL: "http://backend", TG_DB_PATH: ":memory:" });
  const { readHealth } = await import("../health.ts");
  const { openDatabase, closeDatabase } = await import("../store/db.ts");
  const { createBot } = await import("../bot/index.ts");
  const { runOutboxCycle } = await import("./outbox.ts");
  openDatabase();
  t.after(closeDatabase);
  const bot = new Bot("test", { client: { fetch: async () => Response.json({ ok: true, result: [] }) } });
  bot.api.config.use(...createBot(() => null).api.config.installedTransformers());
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 503 }));
  await runOutboxCycle(bot);
  assert.equal(readHealth().backendOkAt, null);
  fetch.mock.mockImplementation(async () => Response.json({ notifications: [] }));
  await runOutboxCycle(bot);
  assert.ok(readHealth().backendOkAt);
  assert.equal(readHealth().telegramOkAt, null);
  await bot.api.getUpdates();
  assert.ok(readHealth().telegramOkAt);
});
