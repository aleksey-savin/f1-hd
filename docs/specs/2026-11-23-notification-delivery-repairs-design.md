# Notification delivery and read-state repairs

**Status** — Approved for implementation on 24 November 2026.

The original [bell design](../superpowers/specs/2026-09-12-in-app-notifications-design.md) defines the existing screens, categories of recipients and distinction between inbox rows and ticket watermarks. This repair covers the defects found in the review of [notification behavior](../notifications.md). It applies to the backend, portal and Telegram service.

## Approaches and access decision

The user chose to notify managers only about tickets they can open. The alternative was a generic alert for an inaccessible ticket. Scoped delivery keeps personal notifications actionable and avoids disclosing even the existence of an unrelated ticket.

For bell, personal email and personal Telegram manager notifications, require both manager eligibility and the existing ticket-view authorization, including company and own-ticket rules. Apply current access before generating the personal delivery and recheck queued personal ticket deliveries before release. Filter stored ticket-linked bell rows and their counts against current access. Store the recipient user ID on new personal queue rows. For legacy queued personal ticket messages, resolve the destination to a unique active account and recheck access, suppressing delivery and recording a reason when identity or access cannot be established. Apply this rule to legacy personal scheduled-work messages as well: suppress a pre-rendered multi-ticket message when its referenced tickets cannot all be verified. Shared Telegram destinations continue to follow their explicitly configured group routing. For work involving several tickets, select a linked ticket the recipient can open, store its ID and number, and omit details of other tickets from their personal message. Use a stable choice per recipient so retries target the same ticket. Exclude deleted, service and currently banned personal users for ordinary event notifications, including absence decisions. Keep authentication and transactional verification messages on their existing paths.

## Durable events and fan-out

On standalone MongoDB, save each ordinary ticket, comment or work notification event with its source change in the same document write. Keep a distinct event identity, event time, actor, audience inputs and content snapshot. Capture changes through every supported writer, including bulk, import and MCP paths. Two transitions before a cron tick must produce two events. Include assignment changes and suppress self-assignment and already-notified assignments across channels.

Drain events using conditional claims. Materialize each eligible recipient/channel delivery under a stable event key. A retry fills missing rows and preserves successful ones. A worker may retire only the event it claimed, after delivery rows or intentional skips are accounted for. Preserve conversation-origin message suppression, waiting reminders, forced approval channels and group routing. Protect private event snapshots from ordinary API projections. Keep processed state bounded and release completed event payloads.

Upgrade with writers stopped together. Convert each existing pending action once, preserving saved latches and suppressions. History already overwritten by the old single-slot format cannot be reconstructed. Existing deliveries without an event key cannot always be correlated with a legacy pending event. Document that cutover limitation. Document how to drain pending work before rollback. Local queue deduplication covers retries during fan-out. External provider acceptance followed by a crash before acknowledgement still has at-least-once delivery semantics.

## Delivery workers and message content

Telegram outcomes distinguish sent, permanent failure, retryable attempted failure and deferred without sending. Only attempted sends consume the delivery budget. Persist the provider's retry deadline and honor it across worker restarts. Settle each lease in one conditional database write against its identity and validity, including counters and release. Stale acknowledgements leave newer claims intact. Record backend and Telegram health independently from successful contact with each service. An idle queue provides no fresh Telegram evidence. Render user-controlled plain text and rich content through the appropriate escaped or sanitized email and Telegram formatters, preserving intended formatting and links.

## Bell, ticket watermarks and preferences

- Use a compound cursor matching the descending timestamp and ID sort. Keep timestamp-only requests usable during rollout.
- Select a bounded batch of eligible rows, advance each ticket watermark to the latest represented event time, then mark those exact rows read. Persist a cutoff for a single read-all operation so arrivals are left unread. A retry after an interrupted write must converge. Preserve monotonic watermarks and the previous watermark used by the ticket chronicle. Legacy rows without an event time use their creation time.
- Apply frontend responses only to their originating session, request and filter. Keep the desktop popover and mobile sheet. Expose retry for failed reads and loads. Bulk marking handles queues larger than 500 and leaves failed items visibly unread. Clean up owned bell rows and watermarks when a ticket is deleted through supported deletion paths.
- Expose all applicable category switches in the existing global and personal matrices, including absences, reports and user review. Match effective defaults on legacy records to the displayed values. Preserve role/module visibility and forced channels.

## Acceptance and rollout

Use local fixtures for access changes, company boundaries, multi-ticket work, back-to-back events, interrupted fan-out, concurrent claims, throttling, health, safe formatting, equal-time pagination, partial read operations, large queues, late responses and old preference records. Run the repository, backend, frontend and Telegram gates. Update the operator guide and unreleased changelog after verification, including the current 14 categories, ten named facets plus «Все», module producers, shared approval recipients, delivery guarantees and retention. Implementation, verification and deployment are separate milestones.
