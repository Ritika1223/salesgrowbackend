const mongoose = require("mongoose");

const ChristmasDrawSchema = new mongoose.Schema(
  {
    participantName: { type: String, required: true, trim: true },
    participantKey: { type: String, required: true, unique: true },
    gifteeName: { type: String, required: true, trim: true },
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ChristmasEmployee",
      required: true,
      unique: true,
    },
  },
  { timestamps: true }
);

module.exports =
  mongoose.models.ChristmasDraw ||
  mongoose.model("ChristmasDraw", ChristmasDrawSchema);
