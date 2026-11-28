# Additional payment filter for open tickets

The staff list at `/tickets` offers «Доп. оплата» as a one-click toggle in the
toolbar and as «Все / Есть» in the shared «Фильтр» sheet. The controls share one
selection. The applied badge can clear it, and the list's reset clears it with
the other filters. The facet combines with search, queues and other filters.
The customer dashboard and ticket archive are outside this feature's scope.

The open-list API classifies only tickets in the caller's normal ticket scope.
Staff with `servicePlan.read` and active Finances receive a boolean per ticket.
The work-based rule additionally requires `work.read`. The API uses the
existing permissions for work records and prices.

A ticket matches when either rule applies.

- Its company has an active attached hourly service covering the ticket's
  category. This rule applies before any work is scheduled or performed.
- It has a linked work for the same company, its category is covered by a
  non-hourly service with a positive out-of-hours rate, and a positive part of
  the interval falls outside the billing schedule. Use the actual interval for
  completed work and the planned interval for unfinished scheduled work.
  Work marked as included or linked to an always-included category is excluded.

Use the attachment's start calendar date and the ticket creation day to
determine applicability. A legacy attachment without a start date is already
active. Use the billing schedule, production calendar and organization time
zone through the shared billing functions. Evaluate on the normal list load
and refresh, including the existing refresh after work changes.

The staff list already loads all scoped open tickets and computes the
queue counts locally. A batched server classification and a local boolean
facet preserve that behavior. The server retains the source tariff and work
data. A separate query on every toggle would add round trips and duplicate
the existing facet composition.
