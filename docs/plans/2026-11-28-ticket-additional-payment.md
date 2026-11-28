# Additional payment filter implementation plan

**Goal** — Add the approved «Доп. оплата» facet to the staff open-ticket list.

**Design** — [Additional payment filter for open tickets](../specs/2026-11-28-ticket-additional-payment-design.md).

- [x] Exercise applicability, permissions and work classification in backend
  tests. Cover an hourly ticket without work, mismatched categories and
  companies, a partial overlap, actual time replacing planned time, missing
  dates, included work and a zero rate.
- [x] Implement `additionalPaymentTicketIds(tickets, { preferences, mayReadWorks })`
  in `backend/services/ticketAdditionalPayment.js`. Batch the company, tariff and
  work reads and reuse the billing calendar and overlap calculation.
- [x] In `backend/controllers/ticket.js`, publish
  `canFilterAdditionalPayment: true` and ticket `hasAdditionalPayment` only
  for eligible callers of the open list.
- [x] Connect the toolbar toggle and sheet segment in the ticket list to one
  store facet. Verify that search and queue counts compose with it, reset clears
  it, and a refresh without permission clears the selection.
- [x] Record the new behavior under Unreleased and run the backend, frontend and
  repository checks. Review the finished diff against the approved scope.

The implementation is in the working tree. The focused backend tests,
frontend checks and browser interaction checks passed. The full backend run
reported an unrelated data masking audit failure for in-progress notification
fields and cancellations from the test runner. Deployment is pending.
