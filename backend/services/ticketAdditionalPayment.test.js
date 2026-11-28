require("module-alias/register");

const assert = require("node:assert/strict");
const { test } = require("node:test");
const Company = require("@/models/company");
const ServicePlan = require("@/models/finances/servicePlan");
const Work = require("@/models/work");

const preferences = {
  timezone: "Asia/Vladivostok",
  modules: { finances: { isActive: true } },
  productionCalendar: { isActive: false },
};
const date = (value) => new Date(value);
const ticket = (_id, categoryId, companyId = "client", createdAt = "2026-06-01T00:00:00Z") => ({
  _id,
  categoryId,
  company: { _id: companyId },
  createdAt: date(createdAt),
});
const fixed = (_id, categoryId, pricePerHourNonWorking) => ({
  _id,
  type: "fixedPrice",
  companyWorkSchedule: true,
  ticketCategories: [{ _id: categoryId }],
  pricePerHourNonWorking,
});
const chain = (rows) => ({
  select() { return this; },
  populate() { return this; },
  lean: async () => rows,
});
const company = {
  _id: "client",
  servicePlans: [
    { _id: "hourly", isActiveSince: date("2026-06-01T00:00:00Z") },
    { _id: "fixed" },
    { _id: "free-overtime" },
  ],
  workSchedule: { Monday: { isWorking: true, start: "09:00", end: "18:00" } },
};
const plans = [
  { _id: "hourly", tariffing: { type: "hourly" }, ticketCategories: [{ _id: "hourly-category" }] },
  fixed("fixed", "fixed-category", 1200),
  fixed("free-overtime", "free-category", 0),
];

const index = (tickets, mayReadWorks) =>
  require("./ticketAdditionalPayment").additionalPaymentTicketIds(tickets, {
    preferences,
    mayReadWorks,
  });

test("an applicable hourly tariff matches before work and independently of work permission", async (t) => {
  t.mock.method(Company, "find", () => chain([company]));
  t.mock.method(ServicePlan, "find", () => chain(plans));
  const findWork = t.mock.method(Work, "find", () => chain([]));
  const matches = await index([
    ticket("hourly", { _id: "hourly-category" }, "client", "2026-05-31T21:00:00Z"),
    ticket("before-activation", "hourly-category", "client", "2026-05-31T13:00:00Z"),
    ticket("other-company", "hourly-category", "other"),
    ticket("wrong-category", "other"),
    ticket("fixed", "fixed-category"),
  ], false);

  assert.deepEqual([...matches], ["hourly"]);
  assert.equal(findWork.mock.callCount(), 0);
});

test("matches positive, billable time outside the schedule in actual or planned work", async (t) => {
  t.mock.method(Company, "find", () => chain([company]));
  t.mock.method(ServicePlan, "find", () => chain(plans));
  const offStart = date("2026-06-01T07:50:00Z");
  const offEnd = date("2026-06-01T08:20:00Z");
  const insideEnd = date("2026-06-01T08:00:00Z");
  const forTicket = (id, fields = {}) => ({
    company: "client",
    tickets: [{ _id: id }],
    startedAt: offStart,
    finishedAt: offEnd,
    ...fields,
  });
  const matchesByTicket = {
    done: forTicket("done"),
    planned: forTicket("planned", {
      scheduled: true,
      startedAt: null,
      finishedAt: null,
      planningToStart: offStart,
      planningToFinish: offEnd,
    }),
    "used-actual": forTicket("used-actual", {
      scheduled: true,
      finishedAt: insideEnd,
      planningToStart: offStart,
      planningToFinish: offEnd,
    }),
    included: forTicket("included", { withinPlan: true }),
    "zero-rate": forTicket("zero-rate"),
    exempt: forTicket("exempt", {
      tickets: [{ _id: "exempt" }, { _id: "linked", categoryId: { _id: "included-category" } }],
    }),
    incomplete: forTicket("incomplete", { scheduled: true, finishedAt: null, planningToStart: offStart }),
    reversed: forTicket("reversed", { finishedAt: date("2026-06-01T07:30:00Z") }),
    "other-company": forTicket("other-company", { company: "other" }),
  };
  const findWork = t.mock.method(Work, "find", () => chain(Object.values(matchesByTicket)));
  const matches = await index(
    Object.keys(matchesByTicket).map((id) =>
      ticket(id, id === "zero-rate" ? "free-category" : "fixed-category"),
    ),
    true,
  );

  assert.deepEqual([...matches], ["done", "planned"]);
  assert.equal(findWork.mock.callCount(), 1);
  assert.ok(!findWork.mock.calls[0].arguments[0].tickets.$in.includes("zero-rate"));
});

test("the staff and tariff permissions both gate the facet, independently of work permission", () => {
  const { canFilterAdditionalPayment } = require("./ticketAdditionalPayment");
  const actor = (tariffs, isEndUser = false) => ({
    isEndUser,
    can: ({ servicePlan }) => tariffs && servicePlan?.includes("read"),
  });

  assert.equal(canFilterAdditionalPayment(actor(true), preferences), true);
  assert.equal(canFilterAdditionalPayment(actor(false), preferences), false);
  assert.equal(canFilterAdditionalPayment(actor(true, true), preferences), false);
  assert.equal(canFilterAdditionalPayment(actor(true), {}), false);
});
