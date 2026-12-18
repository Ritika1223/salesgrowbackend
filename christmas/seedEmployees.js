const EMPLOYEES = require("./employeeList");
const ChristmasEmployee = require("./models/ChristmasEmployee");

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

    if (!existing.assigned && existing.name !== name) {
      existing.name = name;
      await existing.save();
    }
  }

  if (keys.length) {
    await ChristmasEmployee.deleteMany({
      assigned: false,
      nameKey: { $nin: keys },
    });
  }
}

module.exports = { ensureEmployees, cleanName };
