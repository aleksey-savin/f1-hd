const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");

const FIELDS = {
  Ticket: "_id num title description company applicantId updatedBy createdBy deadline isClosed state responsibles finishedBy closingComment returningComment rejected aiSpeech",
  Comment: "_id ticketId createdBy content channel",
  Work: "_id tickets executor updatedBy createdBy planningToStart planningToFinish visitRequired scheduled finishedAt",
};
const assignmentEvents = new Set(["new ticket", "process ticket", "request help"]);
const allChannels = () => ({ email: true, telegram: true, inApp: true });
const ticketFields = "_id num title company applicantId responsibles._id isClosed";

function pick(source, fields) {
  const plain = source.toObject ? source.toObject({ depopulate: true, transform: false }) : source;
  return Object.fromEntries(fields.split(" ").filter(key => plain[key] !== undefined).map(key => [key, plain[key]]));
}

async function snapshot(kind, source, at, action = source.notifications?.lastAction) {
  const data = pick(source, FIELDS[kind]);
  data.notifications = { ...pick(source.notifications || {}, "skipApplicant fromConversation"), lastAction: action };
  let tickets;
  if (kind !== "Ticket") {
    const ids = kind === "Work" ? source.tickets : [source.ticketId];
    const Ticket = require("../../models/ticket").Ticket;
    const rows = await Ticket.find({ _id: { $in: ids } }).select(ticketFields).lean();
    const byId = new Map(rows.map(ticket => [String(ticket._id), ticket]));
    tickets = ids.map(id => byId.get(String(id))).filter(Boolean);
  }
  if (kind === "Ticket") {
    data.rejected = (data.rejected || []).slice(-1);
    data.responsibles = (data.responsibles || []).map(({ _id, isNotified }) => ({ _id, isNotified }));
    if (assignmentEvents.has(data.notifications.lastAction)) {
      for (const person of data.responsibles) {
        if (String(person._id) === String(data.updatedBy)) person.isNotified = allChannels();
      }
    }
  }
  return { at, data, ...(tickets ? { tickets } : {}) };
}

function sourceEventPlugin(schema, { kind }) {
  schema.add({
    notificationEvents: { type: mongoose.Schema.Types.Mixed, select: false },
    notificationReady: { type: Boolean, select: false },
    notificationLease: { type: String, select: false },
    notificationLeaseUntil: { type: Date, select: false },
  });
  schema.index({ notificationReady: 1, notificationLeaseUntil: 1 }, { partialFilterExpression: { notificationReady: true } });
  for (const method of ["toJSON", "toObject"]) {
    const options = schema.get(method) || {};
    const original = options.transform;
    schema.set(method, { ...options, transform(doc, result, opts) {
      for (const field of ["notificationEvents", "notificationReady", "notificationLease", "notificationLeaseUntil"]) delete result[field];
      return original?.(doc, result, opts) ?? result;
    } });
  }
  schema.pre("save", async function capture() {
    const requested = this.notifications?.pending && (this.isNew || this.isModified("notifications"));
    const actions = new Set(requested ? [this.notifications.lastAction] : []);
    const retained = new Set((this.$locals.messagingResponsibles || []).map(String));
    if (kind === "Ticket" && !this.isNew) {
      if (this.isModified("deadline") && !actions.has("process ticket")) actions.add("update deadline");
      const assigned = this.isModified("responsibles") && this.responsibles.some(person =>
        !retained.has(String(person._id)) && String(person._id) !== String(this.updatedBy));
      if (assigned && !Array.from(actions).some(action => assignmentEvents.has(action))) actions.add("process ticket");
    }
    if (!actions.size) return;
    const at = kind === "Comment" ? this.createdAt ?? new Date() : new Date();
    if (requested) this.notifications.pending = false;
    if (kind === "Work" && (!this.scheduled || this.finishedAt)) return;
    if (kind === "Ticket" && !requested) this.activity = { at, by: this.updatedBy };
    for (const action of actions) {
      const event = await snapshot(kind, this, at, action);
      if (kind === "Ticket" && assignmentEvents.has(action)) {
        for (const person of event.data.responsibles) {
          if (retained.has(String(person._id))) person.isNotified = allChannels();
        }
        for (const person of this.responsibles) person.isNotified = allChannels();
      }
      // A dotted $set appends independently of changes to other pending events.
      this.set(`notificationEvents.${randomUUID()}`, event);
    }
    this.notificationReady = true;
    // An instance may be reused after a worker has already drained it.
    this.markModified("notificationReady");
  });
}

async function migratePendingEvents() {
  const models = [require("../../models/ticket").Ticket, require("../../models/comment"), require("../../models/work")];
  let converted = 0;
  for (const Model of models) {
    for await (const source of Model.find({ "notifications.pending": true }).lean().cursor()) {
      const update = { "notifications.pending": false };
      if (Model.modelName !== "Work" || (source.scheduled && !source.finishedAt)) {
        const event = await snapshot(Model.modelName, source, source.updatedAt ?? source.createdAt ?? new Date());
        update[`notificationEvents.${randomUUID()}`] = event;
        update.notificationReady = true;
        if (Model.modelName === "Ticket" && assignmentEvents.has(source.notifications.lastAction)) {
          update.responsibles = (source.responsibles || []).map(person => ({ ...person, isNotified: allChannels() }));
        }
      }
      const result = await Model.collection.updateOne({ _id: source._id, "notifications.pending": true }, { $set: update });
      converted += result.modifiedCount;
    }
  }
  return converted;
}

async function drainEvents(Model, handle, filter = {}) {
  for (let count = 0; count < 100; count++) {
    const now = new Date();
    const token = randomUUID();
    const source = await Model.collection.findOneAndUpdate({
      notificationReady: true, mcpPendingWrite: null,
      $or: [{ notificationLeaseUntil: null }, { notificationLeaseUntil: { $lte: now } }], ...filter,
    }, { $set: { notificationLease: token, notificationLeaseUntil: new Date(+now + 300000) } }, {
      returnDocument: "after", projection: { notificationEvents: 1, aiSpeech: 1, title: 1, description: 1 },
    });
    if (!source) break;
    const [entry] = Object.entries(source.notificationEvents ?? {}).sort(([, a], [, b]) => a.at - b.at);
    const claim = { _id: source._id, notificationLease: token, notificationLeaseUntil: { $gt: new Date() } };
    if (entry) {
      const [id, event] = entry;
      const persistChoices = async choices => {
        const result = await Model.collection.updateOne({ ...claim, notificationLeaseUntil: { $gt: new Date() } },
          { $set: { [`notificationEvents.${id}.choices`]: choices } });
        if (!result.matchedCount) throw new Error("Notification event lease expired");
      };
      try {
        await handle({ ...event, id, persistChoices }, source);
      } catch (error) {
        require("../../utils/logger").log("warn", "Notification event retained for retry", { model: Model.modelName, id, error: error.message });
        continue;
      }
    }
    const unset = ["notificationLease", "notificationLeaseUntil"];
    if (entry) unset.push(`notificationEvents.${entry[0]}`);
    await Model.collection.updateOne({ ...claim, notificationLeaseUntil: { $gt: new Date() } }, [
      { $unset: unset },
      { $set: { notificationReady: { $cond: [
        { $gt: [{ $size: { $objectToArray: { $ifNull: ["$notificationEvents", {}] } } }, 0] }, true, "$$REMOVE",
      ] } } },
    ]);
  }
}
module.exports = { sourceEventPlugin, migratePendingEvents, drainEvents, snapshot };
