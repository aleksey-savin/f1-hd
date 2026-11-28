const mongoose = require("mongoose");

const Schema = mongoose.Schema;

const workSchema = new Schema(
  {
    mcpPendingWrite: { type: String, select: false },
    description: {
      type: String,
      required: false,
    },
    visitRequired: {
      type: Boolean,
      required: false,
    },
    startedAt: {
      type: Date,
      required: false,
    },
    finishedAt: {
      type: Date,
      required: false,
    },
    finishedBy: {
      _id: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: false,
      },
      firstName: String,
      lastName: String,
      profileImagePath: String,
    },
    scheduled: {
      type: Boolean,
      required: false,
    },
    planningToStart: {
      type: Date,
      required: false,
    },
    planningToFinish: {
      type: Date,
      required: false,
    },
    executor: {
      _id: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: false,
      },
      firstName: String,
      lastName: String,
      profileImagePath: String,
    },
    tickets: [
      {
        type: Schema.Types.ObjectId,
        ref: "Ticket",
        required: true,
      },
    ],
    company: {
      type: Schema.Types.ObjectId,
      ref: "Company",
      required: true,
    },
    // Ссылки, а не копии расходов: одна поездка может относиться к нескольким
    // работам и заявкам, но в отчёте компании учитывается ровно один раз.
    taxiTripIds: [{ type: Schema.Types.ObjectId, ref: "TaxiTrip" }],
    taxiDecision: { type: String, enum: ["pending", "none", "linked"], default: "pending" },
    withinPlan: {
      type: Boolean,
      required: false,
      default: false,
    },
    notifications: {
      lastAction: String,
      pending: Boolean,
    },
    // Стадия биллинга работы. preview — ещё не вошла ни в один отчёт;
    // pendingApproval — отчёт ушёл клиенту; approved — подписан; declined —
    // клиент отклонил, отчёт вернулся к нам на правку.
    // `underReview` из enum убран: его не писала ни одна строка кода (метка в
    // Report/work-format.ts оставлена для старых данных, если такие найдутся).
    finances: {
      status: {
        type: String,
        enum: ["preview", "pendingApproval", "approved", "declined"],
      },
      // Подпись нашей стороны — ставится при формировании отчёта
      contractor: {
        isConfirmed: Boolean,
        confirmedAt: Date,
        confirmedBy: {
          _id: {
            type: Schema.Types.ObjectId,
            ref: "User",
          },
          firstName: String,
          lastName: String,
        },
      },
      // Подпись стороны клиента: финальный согласующий либо руководитель
      // подразделения, если отчёт делится по филиалам. Поле объявлено давно,
      // но до появления клиентского согласования его никто не заполнял.
      customer: {
        isConfirmed: Boolean,
        confirmedAt: Date,
        confirmedBy: {
          _id: {
            type: Schema.Types.ObjectId,
            ref: "User",
          },
          firstName: String,
          lastName: String,
        },
      },
    },
    createdBy: {
      _id: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
      },
      firstName: String,
      lastName: String,
    },
    updatedBy: {
      _id: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
      },
      firstName: String,
      lastName: String,
    },
  },
  { timestamps: true },
);

// Под выборку запланированных работ по заявкам в getAllOpened
workSchema.index({ tickets: 1, scheduled: 1, finishedAt: 1 });

// Архив работ (getFinished): листинг с сортировкой по завершению и
// выборка по компаниям
workSchema.index({ finishedAt: -1, _id: -1 });
workSchema.index({ company: 1, finishedAt: -1 });
workSchema.index({ taxiTripIds: 1 });

// Живые обновления: работа двигает свои заявки и согласование (см. services/pulseTopics.js)
workSchema.plugin(require("../services/notifications/sourceEvents").sourceEventPlugin, { kind: "Work" });
workSchema.plugin(require("../services/pulsePlugin"), { model: "Work" });

module.exports = mongoose.model("Work", workSchema);
