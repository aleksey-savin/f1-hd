const { Types } = require("mongoose");
const Inbox = require("../../models/inAppNotification");
const TicketRead = require("../../models/ticketRead");
const { ticketListFilter } = require("../ticketScope");
const { latestByTicket } = require("../ticketSeen");

const id = value => new Types.ObjectId(String(value));
const order = { createdAt: -1, _id: -1 };
const cursorFor = row => new Date(row.createdAt).toISOString() + "~" + row._id;
function beforeFilter(cursor) {
  if (!cursor) return {};
  const [time, key] = cursor.split("~");
  const date = new Date(time);
  if (!key) return { createdAt: { $lt: date } };
  return { $or: [{ createdAt: { $lt: date } }, { createdAt: date, _id: { $lt: id(key) } }] };
}

function visibleRows(auth, filter, sort) {
  const scopedLookup = (localField, foreignField, as) => ({ $lookup: {
    from: "tickets", localField, foreignField, as,
    pipeline: [{ $match: ticketListFilter(auth) }, { $project: { _id: 1 } }],
  } });
  return [
    { $match: { userId: id(auth.userId), ...filter } },
    ...(sort ? [{ $sort: order }] : []),
    scopedLookup("ticketId", "_id", "linked"),
    scopedLookup("ticketNum", "num", "legacy"),
    { $match: { $or: [
      { "linked.0": { $exists: true } },
      { ticketId: null, ticketNum: { $ne: null }, "legacy.0": { $exists: true } },
      { ticketId: null, ticketNum: null, kind: { $nin: ["workAdded", "workUpdated"] } },
    ] } },
    { $set: { ticketId: { $ifNull: ["$ticketId", { $arrayElemAt: ["$legacy._id", 0] }, null] } } },
    { $unset: ["linked", "legacy"] },
  ];
}

async function summaryFor(auth) {
  const [summary] = await Inbox.aggregate([...visibleRows(auth, {}), { $facet: {
    categories: [{ $match: { readAt: null } }, { $group: { _id: "$category", count: { $sum: 1 } } }],
    latest: [{ $group: { _id: null, at: { $max: "$createdAt" } } }],
  } }]);
  return {
    unreadCount: summary.categories.reduce((total, row) => total + row.count, 0),
    unreadByCategory: Object.fromEntries(summary.categories.map(row => [row._id, row.count])),
    latestAt: summary.latest[0]?.at ?? null,
  };
}

async function page(auth, categories, before, limit) {
  const filter = beforeFilter(before);
  if (categories) filter.category = { $in: categories };
  const rows = await Inbox.aggregate([...visibleRows(auth, filter, true), { $limit: limit + 1 }]);
  return { items: rows.slice(0, limit), nextBefore: rows.length > limit ? cursorFor(rows[limit - 1]) : null };
}

async function markInboxRead(auth, { ticketId, ticketIds, ids, all, categories, cutoff }) {
  if (!ticketId && !ticketIds?.length && !ids?.length && !all) return 0;
  const at = new Date();
  const filter = { readAt: null, createdAt: { $lte: cutoff ? new Date(Math.min(+at, +new Date(cutoff))) : at } };
  if (ids) filter._id = { $in: ids.map(id) };
  if (categories) filter.category = { $in: categories };
  const stages = visibleRows(auth, filter, true);
  if (ticketId || ticketIds) stages.push({ $match: { ticketId: { $in: (ticketIds ?? [ticketId]).map(id) } } });
  stages.push({ $limit: 200 }, { $project: { ticketId: 1, createdAt: 1, eventAt: 1 } });
  let updated = 0;
  for (;;) {
    const rows = await Inbox.aggregate(stages);
    if (!rows.length) return updated;
    const ops = [...latestByTicket(rows)].map(([ticketId, seenAt]) => ({
      updateOne: { filter: { userId: auth.userId, ticketId }, update: { $max: { seenAt } }, upsert: true },
    }));
    if (ops.length) await TicketRead.bulkWrite(ops, { ordered: false });
    const result = await Inbox.updateMany({ userId: auth.userId, readAt: null, _id: { $in: rows.map(row => row._id) } }, { $set: { readAt: at } });
    updated += result.modifiedCount;
    if (rows.length < 200) return updated;
  }
}

async function removeTicketNotifications(ticket) {
  await Inbox.deleteMany({ $or: [{ ticketId: ticket._id }, { ticketId: null, ticketNum: ticket.num }] });
  await TicketRead.deleteMany({ ticketId: ticket._id });
}

module.exports = { page, beforeFilter, cursorFor, summaryFor, markInboxRead, removeTicketNotifications };
