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
  if (removedIds.length) {
    await ChristmasDraw.deleteMany({ employeeId: { $in: removedIds } });
    await ChristmasEmployee.deleteMany({ _id: { $in: removedIds } });
  }

  await repairAssignments();
}

async function repairAssignments() {
  const draws = await ChristmasDraw.find().select("employeeId").lean();
  const usedIds = draws.map((row) => row.employeeId);

  if (usedIds.length) {
    await ChristmasEmployee.updateMany(
      { _id: { $in: usedIds }, assigned: { $ne: true } },
      { $set: { assigned: true } }
    );
  }

  // A draw locks the name before the pair is saved. Wait briefly so that
  // in-flight draw is not put back into the hat.
  const staleBefore = new Date(Date.now() - 20000);
  const unused = {
    assigned: true,
    updatedAt: { $lte: staleBefore },
  };
  if (usedIds.length) unused._id = { $nin: usedIds };

  await ChristmasEmployee.updateMany(unused, { $set: { assigned: false } });
}

module.exports = { ensureEmployees, cleanName };
