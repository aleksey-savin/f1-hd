require("module-alias/register");
const mongoose = require("mongoose");
const { migratePendingEvents } = require("../services/notifications/sourceEvents");

async function main() {
  const { MONGODB_USERNAME, MONGODB_PASSWORD, MONGODB_DATABASE } = process.env;
  await mongoose.connect(`mongodb://${MONGODB_USERNAME}:${MONGODB_PASSWORD}@mongodb:27017/${MONGODB_DATABASE}?authSource=admin`);
  if (process.argv.includes("--apply")) {
    console.log("Converted legacy pending sources:", await migratePendingEvents());
  } else {
    const models = [require("../models/ticket").Ticket, require("../models/comment"), require("../models/work")];
    for (const model of models) console.log(model.modelName, await model.countDocuments({ "notifications.pending": true }));
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => mongoose.disconnect());
