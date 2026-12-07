require("module-alias/register");

const assert = require("node:assert/strict");
const { mock, test } = require("node:test");
const { Types } = require("mongoose");
const Company = require("@/models/company");
const Counter = require("@/models/counter");
const Preferences = require("@/models/preferences");
const ServicePlan = require("@/models/finances/servicePlan");
const TicketCategory = require("@/models/ticketCategory");

// Loading the ticket model checks the ticket number counter at startup.
const findCounter = mock.method(Counter, "findById", async () => ({ seq: 1 }));
const { Ticket } = require("@/models/ticket");
findCounter.mock.restore();

const { annotateWorks, previewWork } = require("./workPreview");

const companyId = new Types.ObjectId();
const categoryId = new Types.ObjectId();
const planId = new Types.ObjectId();
const noCategory = { _id: new Types.ObjectId(), company: { _id: companyId } };
const nullCategory = { ...noCategory, _id: new Types.ObjectId(), categoryId: null };
const categorized = { ...noCategory, _id: new Types.ObjectId(), categoryId };

const leanResult = (value) => ({ select() { return this; }, lean: async () => value });
const setUp = (t, tickets, { exempt = false } = {}) => {
  t.mock.method(Ticket, "find", () => leanResult(tickets));
  t.mock.method(Company, "findById", () => leanResult({
    _id: companyId,
    servicePlans: [{ _id: planId }],
    workSchedule: { Monday: { isWorking: true, start: "09:00", end: "18:00" } },
  }));
  t.mock.method(ServicePlan, "find", () => leanResult([{
    _id: planId,
    type: "fixedPrice",
    ticketCategories: [{ _id: categoryId }],
    companyWorkSchedule: true,
    tariffingPeriod: 15,
    pricePerHourNonWorking: 1200,
  }]));
  t.mock.method(Preferences, "findOne", () => leanResult({
    timezone: "UTC",
    productionCalendar: { isActive: false },
  }));
  // Keep Mongoose's real category query casting and replace only the DB read.
  t.mock.method(TicketCategory.collection, "find", (filter) => ({
    toArray: async () => (exempt && filter.alwaysWithinPlan &&
      filter._id.$in.some((id) => categoryId.equals(id))
      ? [{ _id: categoryId, title: "Covered" }]
      : []),
  }));
};

const workFor = (tickets) => ({
  _id: new Types.ObjectId(),
  tickets: tickets.map(({ _id }) => _id),
  startedAt: new Date("2026-06-01T18:00:00Z"),
  finishedAt: new Date("2026-06-01T18:20:00Z"),
  withinPlan: false,
});
const preview = ({ tickets, startedAt, finishedAt }) =>
  previewWork({ ticketIds: tickets.map(String), startedAt, finishedAt });

test("ticket card can render a completed work on an uncategorized ticket", async (t) => {
  setUp(t, [noCategory]);
  assert.deepEqual(await annotateWorks({ works: [workFor([noCategory])] }), {});
});

test("work preview reports no matching tariff when the category is null", async (t) => {
  setUp(t, [nullCategory]);
  const result = await preview(workFor([nullCategory]));
  assert.equal(result.hasServicePlan, false);
  assert.equal(result.alwaysWithinPlan, false);
  assert.equal(result.overtime, null);
});

test("the category of another linked ticket still determines the work tariff", async (t) => {
  const tickets = [noCategory, categorized];
  setUp(t, tickets);
  const work = workFor(tickets);
  const expected = { actualMinutes: 20, roundedMinutes: 30 };
  assert.deepEqual(await annotateWorks({ works: [work] }), { [work._id]: expected });
  const result = await preview(work);
  assert.equal(result.hasServicePlan, true);
  assert.equal(result.overtime?.actualMinutes, 20);
  assert.equal(result.overtime?.roundedMinutes, 30);
});

test("the exempt category of another linked ticket still suppresses overtime", async (t) => {
  const tickets = [nullCategory, categorized];
  setUp(t, tickets, { exempt: true });
  const work = workFor(tickets);
  assert.deepEqual(await annotateWorks({ works: [work] }), {});
  const result = await preview(work);
  assert.equal(result.alwaysWithinPlan, true);
  assert.equal(result.alwaysWithinPlanCategory, "Covered");
  assert.equal(result.overtime, null);
});
