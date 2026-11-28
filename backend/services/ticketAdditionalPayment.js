const Company = require("@/models/company");
const ServicePlan = require("@/models/finances/servicePlan");
const Work = require("@/models/work");
const {
  calcSingleWorkOvertime,
  loadBillingCalendar,
  normalizePlan,
  resolveSchedule,
} = require("@/services/servicePlanBilling");
const { dayKey, resolveTimezone } = require("@/utils/datetime");

const canFilterAdditionalPayment = (auth, preferences) =>
  Boolean(
    !auth.isEndUser &&
      preferences?.modules?.finances?.isActive &&
      auth.can({ servicePlan: ["read"] }),
  );

const loadTariffsByCompany = async (tickets) => {
  const companyIds = [
    ...new Set(tickets.map((ticket) => ticket.company?._id?.toString()).filter(Boolean)),
  ];
  if (!companyIds.length) return new Map();

  const companies = await Company.find({ _id: { $in: companyIds } })
    .select("servicePlans workSchedule")
    .lean();
  const planIds = [
    ...new Set(
      companies.flatMap(({ servicePlans }) =>
        (servicePlans || []).map(({ _id }) => _id?.toString()).filter(Boolean),
      ),
    ),
  ];
  if (!planIds.length) return new Map();

  const plans = await ServicePlan.find({ _id: { $in: planIds } })
    .select("ticketCategories type tariffingPeriod tariffing pricePerHourNonWorking companyWorkSchedule customProvisionSchedule")
    .lean();
  const plansById = new Map(plans.map((plan) => [
    String(plan._id), {
      plan,
      tariff: normalizePlan(plan),
      categories: new Set(plan.ticketCategories?.map(({ _id }) => String(_id))),
    },
  ]));

  return new Map(companies.map((company) => [
    String(company._id),
    (company.servicePlans || []).flatMap((attachment) => {
      const entry = plansById.get(String(attachment._id));
      if (!entry) return [];
      return [{
        tariff: entry.tariff,
        categories: entry.categories,
        schedule: resolveSchedule(entry.plan, company),
        activeSince: attachment.isActiveSince?.toISOString().slice(0, 10),
      }];
    }),
  ]));
};

const billingInterval = (work) => {
  const startedAt = work.finishedAt ? work.startedAt : work.planningToStart;
  const finishedAt = work.finishedAt ?? work.planningToFinish;
  if (startedAt && finishedAt && startedAt < finishedAt) {
    return { startedAt, finishedAt };
  }
  return null;
};

// The caller supplies the tickets that passed its open-ticket access filter.
const additionalPaymentTicketIds = async (tickets, { preferences, mayReadWorks }) => {
  const matches = new Set();
  const workCandidates = new Map();
  const zone = resolveTimezone(preferences);
  const tariffsByCompany = await loadTariffsByCompany(tickets);

  for (const ticket of tickets) {
    const companyId = String(ticket.company?._id);
    const companyTariffs = tariffsByCompany.get(companyId);
    if (!companyTariffs?.length || !ticket.categoryId) continue;

    const categoryId = String(ticket.categoryId?._id ?? ticket.categoryId);
    const createdDay = ticket.createdAt ? dayKey(ticket.createdAt, zone) : "";
    const tariffs = companyTariffs.filter(
      ({ categories, activeSince }) =>
        categories.has(categoryId) && (!activeSince || createdDay >= activeSince),
    );
    const ticketId = String(ticket._id);
    if (tariffs.some(({ tariff }) => tariff.type === "hourly")) {
      matches.add(ticketId);
    } else if (mayReadWorks) {
      const billableTariffs = tariffs.filter(
        ({ tariff }) => tariff.pricePerHourNonWorking > 0,
      );
      if (billableTariffs.length) {
        workCandidates.set(ticketId, { companyId, tariffs: billableTariffs });
      }
    }
  }

  if (!workCandidates.size) return matches;

  const works = await Work.find({
    tickets: { $in: [...workCandidates.keys()] },
    $or: [{ finishedAt: { $ne: null } }, { finishedAt: null, scheduled: true }],
  })
    .select("tickets company withinPlan startedAt finishedAt planningToStart planningToFinish")
    .populate({
      path: "tickets",
      select: "categoryId",
      populate: { path: "categoryId", match: { alwaysWithinPlan: true }, select: "_id" },
    })
    .lean();

  const billableWorks = works.flatMap((work) => {
    // Work writes and the work preview treat any linked exempt category as included.
    if (work.withinPlan || work.tickets.some((ticket) => ticket?.categoryId)) return [];
    const interval = billingInterval(work);
    return interval ? [{ work, interval }] : [];
  });
  if (!billableWorks.length) return matches;

  const calendar = await loadBillingCalendar(
    billableWorks.map(({ interval }) => interval),
    zone,
    preferences,
  );
  for (const { work, interval } of billableWorks) {
    for (const ticket of work.tickets) {
      const ticketId = String(ticket?._id);
      const candidate = workCandidates.get(ticketId);
      if (!candidate || candidate.companyId !== String(work.company)) continue;

      if (candidate.tariffs.some(({ schedule, tariff }) =>
        calcSingleWorkOvertime(schedule, interval, tariff.tariffingPeriod, zone, calendar)
          .actualOvertime > 0,
      )) {
        matches.add(ticketId);
        workCandidates.delete(ticketId);
      }
    }
  }

  return matches;
};

module.exports = { additionalPaymentTicketIds, canFilterAdditionalPayment };
