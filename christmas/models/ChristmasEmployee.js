const mongoose = require("mongoose");

const ChristmasEmployeeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true, unique: true },
    assigned: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

module.exports =
  mongoose.models.ChristmasEmployee ||
  mongoose.model("ChristmasEmployee", ChristmasEmployeeSchema);
