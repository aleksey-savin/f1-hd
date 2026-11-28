# Notification delivery repairs implementation plan

**Goal** — Deliver scoped notifications without dropping pending events, consuming retries for deferred sends, or marking unrelated activity read.

**Architecture** — Capture notification events on the MongoDB source document. Materialize idempotent per-recipient outputs and validate personal ticket access. Keep the existing per-user bell and ticket watermark collections.

**Stack** — Mongoose, Express, React, Zustand, TypeScript and the Telegram worker.

[Approved design](../specs/2026-11-23-notification-delivery-repairs-design.md)

## Global constraints

Support standalone MongoDB and existing queued rows. Preserve group routing, category switches and forced approvals. Test against local fixtures.

## Review focus

Exercise same-millisecond pages, partial reads, revoked access, legacy personal destinations and interrupted fan-out.

## Implementation

- [ ] Capture immutable pending source events in ticket, work and comment writers. Exercise two events before one tick and interrupted delivery. Use conditional retirement and stable output keys in the notification cron.
- [ ] Recheck personal recipients against account and ticket access at creation and release. Resolve legacy destinations conservatively. Render personal scheduled work with one accessible ticket. Cover recipient changes and formatting in channel-specific tests.
- [ ] Implement durable Telegram retry timing and conditional acknowledgements in the bot controller and worker. Test deferral, expired leases and health evidence.
- [ ] Scope bell queries and counts to current ticket access, implement compound pagination and retryable bounded reads, and remove ticket watermarks and bell rows on deletion.
- [ ] Keep frontend read operations scoped to the current session and category, surface retry actions, chunk bulk requests and expose all relevant preferences. Test store transitions and preference round trips.
- [ ] Verify repo, backend, frontend and Telegram gates. Reconcile notifications.md and CHANGELOG.md with the verified behavior and document upgrade and rollback.
