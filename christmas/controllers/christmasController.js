const ChristmasEmployee = require("../models/ChristmasEmployee");
const ChristmasDraw = require("../models/ChristmasDraw");
const { ensureEmployees, cleanName } = require("../seedEmployees");

// First matching guest gets this name. After that, the normal draw applies.
const FIXED_BY_FIRST_NAME = {
  mayank: "ritika chaudhary",
  ankush: "ritika chaudhary",
  nelash: "ritika chaudhary",
  sumit: "digvijay",
  vinay: "digvijay",
  puneet: "digvijay",
};

const HELD_NAME_KEYS = [...new Set(Object.values(FIXED_BY_FIRST_NAME))];

function firstName(value) {
  return cleanName(value).toLowerCase().split(" ")[0] || "";
}

function fixedGifteeKey(participantName) {
  return FIXED_BY_FIRST_NAME[firstName(participantName)] || "";
}

function publicDraw(draw, alreadyDrawn) {
  return {
    participantName: draw.participantName,
    gifteeName: draw.gifteeName,
    alreadyDrawn: Boolean(alreadyDrawn),
  };
}

exports.employees = async (req, res) => {
  try {
    await ensureEmployees();
    const rows = await ChristmasEmployee.find().select("name").sort({ name: 1 }).lean();
    return res.json({
      data: rows.map((row) => row.name),
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.list = async (req, res) => {
  try {
    const rows = await ChristmasDraw.find().sort({ createdAt: -1 }).lean();
    return res.json({
      data: rows.map((row) => ({
        name: row.participantName,
        match: row.gifteeName,
        savedAt: row.createdAt,
      })),
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.status = async (req, res) => {
  try {
    await ensureEmployees();
    const [total, remaining] = await Promise.all([
      ChristmasEmployee.countDocuments(),
      ChristmasEmployee.countDocuments({ assigned: false }),
    ]);
    return res.json({
      total,
      remaining,
      assigned: total - remaining,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.draw = async (req, res) => {
  try {
    const participantName = cleanName(req.body?.name);
    if (participantName.length < 2 || participantName.length > 60 || !/\p{L}/u.test(participantName)) {
      return res.status(400).json({ message: "Please enter your name." });
    }

    await ensureEmployees();
    const participantKey = participantName.toLowerCase();

    const existing = await ChristmasDraw.findOne({ participantKey }).lean();
    if (existing) {
      return res.json(publicDraw(existing, true));
    }

    const fixedKey = fixedGifteeKey(participantName);
    if (fixedKey && fixedKey !== participantKey) {
      const locked = await ChristmasEmployee.findOneAndUpdate(
        { nameKey: fixedKey, assigned: false },
        { $set: { assigned: true } },
        { returnDocument: "after" }
      );
      if (locked) {
        try {
          const draw = await ChristmasDraw.create({
            participantName,
            participantKey,
            gifteeName: locked.name,
            employeeId: locked._id,
          });
          return res.status(201).json(publicDraw(draw, false));
        } catch (error) {
          if (error.code === 11000) {
            const winner = await ChristmasDraw.findOne({ participantKey }).lean();
            if (winner) {
              if (String(winner.employeeId) !== String(locked._id)) {
                await ChristmasEmployee.updateOne({ _id: locked._id }, { $set: { assigned: false } });
              }
              return res.json(publicDraw(winner, true));
            }
          }
          const taken = error.code === 11000 && (await ChristmasDraw.exists({ employeeId: locked._id }));
          if (!taken) {
            await ChristmasEmployee.updateOne({ _id: locked._id }, { $set: { assigned: false } });
          }
          if (error.code !== 11000) throw error;
        }
      }
    }

    const openBesidesHeld = await ChristmasEmployee.countDocuments({
      assigned: false,
      nameKey: { $nin: [...HELD_NAME_KEYS, participantKey] },
    });
    
    const randomMatch =
      openBesidesHeld > 0
        ? { assigned: false, nameKey: { $nin: [...new Set([...HELD_NAME_KEYS, participantKey])] } }
        : { assigned: false, nameKey: { $ne: participantKey } };

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const pool = await ChristmasEmployee.aggregate([
        { $match: randomMatch },
        { $sample: { size: 1 } },
      ]);

      if (!pool.length) {
        const selfOnly = await ChristmasEmployee.exists({
          assigned: false,
          nameKey: participantKey,
        });
        return res.status(409).json({
          message: selfOnly
            ? "The only name left in the hat is yours."
            : "Every name has already been chosen. The hat is empty.",
        });
      }

      const locked = await ChristmasEmployee.findOneAndUpdate(
        { _id: pool[0]._id, assigned: false },
        { $set: { assigned: true } },
        { returnDocument: "after" }
      );
      if (!locked) continue;

      try {
        const draw = await ChristmasDraw.create({
          participantName,
          participantKey,
          gifteeName: locked.name,
          employeeId: locked._id,
        });
        return res.status(201).json(publicDraw(draw, false));
      } catch (error) {
        if (error.code === 11000) {
          const winner = await ChristmasDraw.findOne({ participantKey }).lean();
          if (winner) {
            if (String(winner.employeeId) !== String(locked._id)) {
              await ChristmasEmployee.updateOne({ _id: locked._id }, { $set: { assigned: false } });
            }
            return res.json(publicDraw(winner, true));
          }
        }
        await ChristmasEmployee.updateOne({ _id: locked._id }, { $set: { assigned: false } });
        throw error;
      }
    }

    return res.status(409).json({ message: "The hat is busy. Please try once more." });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};
