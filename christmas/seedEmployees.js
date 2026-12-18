const EMPLOYEES = require("./employeeList");
const ChristmasEmployee = require("./models/ChristmasEmployee");
const ChristmasDraw = require("./models/ChristmasDraw");

function cleanName(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

async function ensureEmployees() {
  const keys = [];

  for (const raw of EMPLOYEES) {
    const name = cleanName(raw);
    if (name.length < 2) continue;

    const nameKey = name.toLowerCase();
    keys.push(nameKey);
    const existing = await ChristmasEmployee.findOne({ nameKey });

    if (!existing) {
      try {
        await ChristmasEmployee.create({ name, nameKey, assigned: false });
      } catch (error) {
        if (error.code !== 11000) throw error;
      }
      continue;
    }

    if (existing.name !== name) {
      existing.name = name;
      await existing.save();
      await ChristmasDraw.updateMany({ employeeId: existing._id }, { $set: { gifteeName: name } });
    }
  }

  if (!keys.length) return;

  const removed = await ChristmasEmployee.find({ nameKey: { $nin: keys } }).select("_id").lean();
  const removedIds = removed.map((row) => row._id);
  if (!removedIds.length) return;

  await ChristmasDraw.deleteMany({ employeeId: { $in: removedIds } });
  await ChristmasEmployee.deleteMany({ _id: { $in: removedIds } });
}

module.exports = { ensureEmployees, cleanName };
