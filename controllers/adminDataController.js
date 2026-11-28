const mongoose = require("mongoose");
const User = require("../models/User");
const Group = require("../models/Group");
const Message = require("../models/Message");
const Conversation = require("../models/Conversation");
const Wallet = require("../models/wallet");
const LiveSession = require("../models/LiveSession");
const HostRequest = require("../models/HostRequest");
const PaymentHistory = require("../models/PaymentHistory");
const UserActivity = require("../models/UserActivity");
const Support = require("../models/Support");
const Investment = require("../models/Investment");
const PlanRequest = require("../models/PlanRequest");
const Withdrawal = require("../models/Withdrawal");
const { roiToRoiMatch, crownForInvestment } = require("../helper/rules");
const { getIncomeSettings, saveIncomeSettings } = require("../helper/incomeSettings");
const { issueUserLogin } = require("./authController");
const { topupInvestment } = require("../services/investmentService");

exports.dashboardSummary = async (req, res) => {
  try {
    const [investRows, roiRows, approvedRows, pendingRows] = await Promise.all([
      Investment.aggregate([{ $group: { _id: null, total: { $sum: "$amount" } } }]),
      Wallet.aggregate([
        {
          $match: {
            direction: "credit",
            type: "SELF_INCOME",
            description: { $regex: "daily ROI", $options: "i" },
          },
        },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
      Withdrawal.aggregate([
        { $match: { status: "approved" } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
      Withdrawal.aggregate([
        { $match: { status: "pending" } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
    ]);

    const totalInvest = Number(investRows[0]?.total || 0);
    const totalRoi = Number(roiRows[0]?.total || 0);
    const totalWithdraw = Number(approvedRows[0]?.total || 0);
    const pendingWithdraw = Number(pendingRows[0]?.total || 0);

    return res.json({
      totalInvest,
      totalRoi,
      totalWithdraw,
      pendingWithdraw,
      balance: totalInvest - totalWithdraw,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.listRoiToRoiIncome = async (req, res) => {
  try {
    const rows = await Wallet.find(roiToRoiMatch())
      .populate({ path: "userId", select: "name nickname referralCode phone" })
      .populate({ path: "fromUserId", select: "name nickname referralCode" })
      .sort({ createdAt: -1 })
      .lean();

    const amount = rows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
    return res.json({ success: true, data: rows, count: rows.length, amount });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.requestCounts = async (req, res) => {
  try {
    const [plan, coins, host, withdrawal] = await Promise.all([
      PlanRequest.countDocuments({ status: "pending" }),
      PaymentHistory.countDocuments({ status: "pending" }),
      HostRequest.countDocuments({ status: "pending" }),
      Withdrawal.countDocuments({ status: "pending" }),
    ]);
    return res.json({ plan, coins, host, withdrawal });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.listAllUsers = async (req, res) => {
  try {
    const [users, investments] = await Promise.all([
      User.find().select("+password").sort({ createdAt: -1 }).lean(),
      Investment.find().select("userId amount status endsAt createdAt").lean(),
    ]);

    const activeTotals = new Map();
    const latestAmount = new Map();
    const now = Date.now();
    for (const row of investments) {
      const key = String(row.userId);
      const amount = Number(row.amount || 0);
      const active = row.status === "active" && new Date(row.endsAt).getTime() > now;
      if (active) {
        activeTotals.set(key, (activeTotals.get(key) || 0) + amount);
      }
      const previous = latestAmount.get(key);
      if (!previous || new Date(row.createdAt).getTime() > previous.at) {
        latestAmount.set(key, { amount, at: new Date(row.createdAt).getTime() });
      }
    }

    for (const user of users) {
      const key = String(user._id);
      user.investmentAmount =
        activeTotals.get(key) || latestAmount.get(key)?.amount || 0;
    }

    return res.json({ users, count: users.length });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

const TEAM_SELECT = "name nickname phone referralCode isActive plan createdAt referredBy isDisabled";

function teamMember(user, extra = {}) {
  return {
    _id: user._id,
    name: user.name || "",
    nickname: user.nickname || "",
    phone: user.phone || "",
    referralCode: user.referralCode || "",
    isActive: Boolean(user.isActive),
    isDisabled: Boolean(user.isDisabled),
    plan: user.plan || "",
    createdAt: user.createdAt || null,
    ...extra,
  };
}

async function findTeamUser(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  if (mongoose.Types.ObjectId.isValid(text)) {
    const byId = await User.findById(text).select(TEAM_SELECT).lean();
    if (byId) return byId;
  }
  return User.findOne({ referralCode: text.toUpperCase() }).select(TEAM_SELECT).lean();
}

exports.getUpline = async (req, res) => {
  try {
    const user = await findTeamUser(req.query.id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const members = [];
    const seen = new Set([String(user._id)]);
    let sponsorId = user.referredBy;
    let level = 1;

    while (sponsorId && level <= 50) {
      const key = String(sponsorId);
      if (seen.has(key)) break;
      seen.add(key);
      const sponsor = await User.findById(sponsorId).select(TEAM_SELECT).lean();
      if (!sponsor) break;
      members.push(teamMember(sponsor, { level }));
      sponsorId = sponsor.referredBy;
      level += 1;
    }

    return res.json({ user: teamMember(user), members });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.getDownline = async (req, res) => {
  try {
    const user = await findTeamUser(req.query.id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const sponsorById = new Map([[String(user._id), user]]);
    const levels = [];
    const seen = new Set([String(user._id)]);
    let parentIds = [user._id];

    for (let level = 1; level <= 21 && parentIds.length; level += 1) {
      const rows = await User.find({ referredBy: { $in: parentIds } })
        .select(TEAM_SELECT)
        .sort({ createdAt: 1 })
        .lean();
      const fresh = rows.filter((row) => !seen.has(String(row._id)));
      fresh.forEach((row) => {
        seen.add(String(row._id));
        sponsorById.set(String(row._id), row);
      });
      levels.push({
        level,
        members: fresh.map((row) => {
          const sponsor = sponsorById.get(String(row.referredBy));
          return teamMember(row, {
            level,
            referredBy: sponsor ? teamMember(sponsor) : null,
          });
        }),
      });
      parentIds = fresh.map((row) => row._id);
    }

    const total = levels.reduce((sum, row) => sum + row.members.length, 0);
    return res.json({ user: teamMember(user), levels, total });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.adjustUserIncome = async (req, res) => {
  try {
    const direction = String(req.body.direction || "").toLowerCase();
    if (!["credit", "debit"].includes(direction)) {
      return res.status(400).json({ message: "Direction must be credit or debit" });
    }

    const amount = Math.round(Number(req.body.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ message: "Enter an amount greater than 0" });
    }

    const found = await findTeamUser(req.body.userId || req.body.id);
    if (!found) {
      return res.status(404).json({ message: "User not found" });
    }

    const user = await User.findById(found._id).select("name referralCode totalEarning totalWithdraw");
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const earning = Number(user.totalEarning || 0);
    const withdrawn = Number(user.totalWithdraw || 0);
    if (direction === "debit" && earning - amount + 0.0001 < withdrawn) {
      const available = Math.max(0, Math.round((earning - withdrawn) * 100) / 100);
      return res.status(400).json({
        message: `Not enough income. Available to debit is $${available}.`,
      });
    }

    user.totalEarning = Math.round((earning + (direction === "credit" ? amount : -amount)) * 100) / 100;
    await user.save();

    await Wallet.create({
      userId: user._id,
      amount,
      direction,
      type: "ADMIN_ADJUST",
      description: direction === "credit"
        ? `Admin credited $${amount} to income`
        : `Admin debited $${amount} from income`,
      transactionId: `ADM-${direction}-${user._id}-${Date.now()}`,
    });

    return res.json({
      message: direction === "credit"
        ? `$${amount} added to income`
        : `$${amount} deducted from income`,
      user: {
        _id: user._id,
        name: user.name,
        referralCode: user.referralCode,
        totalEarning: user.totalEarning,
        totalWithdraw: withdrawn,
        remaining: Math.round((user.totalEarning - withdrawn) * 100) / 100,
      },
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.topupUserInvestment = async (req, res) => {
  try {
    const found = await findTeamUser(req.body.userId || req.body.id);
    if (!found) {
      return res.status(404).json({ message: "User not found" });
    }

    const result = await topupInvestment(found._id, req.body.amount);
    if (!result.success) {
      return res.status(400).json({ message: result.message });
    }

    const user = await User.findById(found._id).select("name referralCode");
    return res.json({
      message: `Added $${result.added}. Investment is now $${result.total}. Daily income stays on $${result.earningNow} until after 12:00 PM on ${result.earningUntil}, then it uses $${result.total}.`,
      previous: result.previous,
      added: result.added,
      total: result.total,
      earningNow: result.earningNow,
      earningUntil: result.earningUntil,
      user: {
        _id: user?._id,
        name: user?.name || "",
        referralCode: user?.referralCode || "",
      },
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.loginAsUser = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    if (user.role === "ADMIN") {
      return res.status(403).json({ message: "Admin accounts cannot be opened from the user list" });
    }
    if (user.isDisabled) {
      return res.status(403).json({
        message: "This account is inactive. Activate it before opening the login.",
      });
    }

    return res.json(issueUserLogin(user));
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.setUserDisabled = async (req, res) => {
  try {
    const { id } = req.params;
    const isDisabled = Boolean(req.body?.isDisabled);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    const user = await User.findByIdAndUpdate(
      id,
      { isDisabled },
      { new: true }
    ).select("+password");

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      message: isDisabled
        ? "User account inactivated. Login is blocked."
        : "User account activated. Login is allowed.",
      user,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.updateUserByAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    const user = await User.findById(id).select("+password");
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const {
      name,
      nickname,
      email,
      phone,
      password,
      city,
      age,
      sex,
      category,
      about,
      walletBalance,
      diamondBalance,
      plan,
      isActive,
      profileMode,
    } = req.body;

    const nextName = name !== undefined ? String(name).trim() : user.name;
    const nextNickname =
      nickname !== undefined ? String(nickname).trim() : user.nickname;
    const nextEmail =
      email !== undefined ? String(email).trim().toLowerCase() : user.email;
    const nextPhone = phone !== undefined ? String(phone).trim() : user.phone;

    if (!nextName || !nextNickname || !nextEmail || !nextPhone) {
      return res.status(400).json({
        message: "Name, nickname, email and phone are required",
      });
    }

    const clash = await User.findOne({
      _id: { $ne: id },
      $or: [
        { name: nextName },
        { nickname: nextNickname },
        { email: nextEmail },
        { phone: nextPhone },
      ],
    });
    if (clash) {
      return res.status(409).json({
        message: "Name, nickname, email or phone is already used",
      });
    }

    user.name = nextName;
    user.nickname = nextNickname;
    user.email = nextEmail;
    user.phone = nextPhone;

    if (password !== undefined && String(password).trim() !== "") {
      if (String(password).trim().length < 6) {
        return res.status(400).json({
          message: "Password must be at least 6 characters",
        });
      }
      user.password = String(password).trim();
    }

    if (city !== undefined) user.city = String(city || "").trim();
    if (sex !== undefined) user.sex = String(sex || "").trim() || null;
    if (category !== undefined) {
      user.category = String(category || "").trim() || null;
    }
    if (about !== undefined) user.about = String(about || "").trim();

    if (age !== undefined && age !== null && String(age).trim() !== "") {
      const parsedAge = Number(age);
      if (!Number.isFinite(parsedAge) || parsedAge < 18 || parsedAge > 99) {
        return res.status(400).json({ message: "Age must be between 18 and 99" });
      }
      user.age = parsedAge;
    }

    if (walletBalance !== undefined && walletBalance !== "") {
      const coins = Number(walletBalance);
      if (!Number.isFinite(coins) || coins < 0) {
        return res.status(400).json({ message: "Invalid wallet balance" });
      }
      user.walletBalance = coins;
    }

    if (diamondBalance !== undefined && diamondBalance !== "") {
      const diamonds = Number(diamondBalance);
      if (!Number.isFinite(diamonds) || diamonds < 0) {
        return res.status(400).json({ message: "Invalid diamond balance" });
      }
      user.diamondBalance = diamonds;
    }

    if (plan !== undefined) {
      const nextPlan = String(plan || "").trim().toUpperCase();
      if (!nextPlan) {
        user.plan = null;
      } else if (["BASIC", "STANDARD", "PREMIUM"].includes(nextPlan)) {
        user.plan = nextPlan;
      } else {
        return res.status(400).json({ message: "Invalid plan" });
      }
    }

    if (isActive !== undefined) {
      user.isActive = Boolean(isActive);
      if (user.isActive) user.hostApproved = true;
    }

    if (profileMode !== undefined) {
      const mode = String(profileMode || "user");
      if (!["user", "host"].includes(mode)) {
        return res.status(400).json({ message: "profileMode must be user or host" });
      }
      user.profileMode = mode;
      if (mode === "host") user.hostApproved = true;
    }

    await user.save();
    const fresh = await User.findById(id).select("+password");

    return res.json({
      message: "User profile updated",
      user: fresh,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: "Duplicate profile field" });
    }
    return res.status(500).json({ message: error.message });
  }
};

exports.deleteUserCompletely = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const uid = user._id;

    await Promise.all([
      Message.deleteMany({
        $or: [{ senderId: uid }, { receiverId: uid }],
      }),
      Conversation.deleteMany({ participants: uid }),
      Wallet.deleteMany({
        $or: [{ userId: uid }, { fromUserId: uid }],
      }),
      Group.deleteMany({ createdBy: uid }),
      Group.updateMany({ members: uid }, { $pull: { members: uid } }),
      LiveSession.deleteMany({ hostId: uid }),
      LiveSession.updateMany(
        { participantIds: uid },
        { $pull: { participantIds: uid } }
      ),
      HostRequest.deleteMany({ userId: uid }),
      PaymentHistory.updateMany(
        { userId: uid },
        {
          $set: {
            userName: user.name || "",
            userEmail: user.email || "",
            userPhone: user.phone || "",
          },
        }
      ),
      UserActivity.deleteMany({ userId: uid }),
      Support.deleteMany({ senderId: uid }),
      User.updateMany(
        {},
        {
          $pull: {
            followers: uid,
            blockedUsers: uid,
            directs: uid,
          },
        }
      ),
      User.updateMany({ referredBy: uid }, { $set: { referredBy: null } }),
    ]);

    await User.deleteOne({ _id: uid });

    return res.json({
      message: "User profile deleted completely.",
      deletedId: String(uid),
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.listAllGroups = async (req, res) => {
  try {
    const groups = await Group.find()
      .populate("members", "name email phone profileMode")
      .populate("createdBy", "name email phone")
      .sort({ updatedAt: -1 })
      .lean();
    return res.json({ groups, count: groups.length });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.listUserControls = async (req, res) => {
  try {
    const [users, investments] = await Promise.all([
      User.find()
        .select("name email phone referralCode roiStopped withdrawStopped isActive plan")
        .sort({ createdAt: -1 })
        .lean(),
      Investment.find({ status: "active", endsAt: { $gt: new Date() } })
        .select("userId amount")
        .lean(),
    ]);

    const totals = new Map();
    for (const row of investments) {
      const key = String(row.userId);
      totals.set(key, (totals.get(key) || 0) + Number(row.amount || 0));
    }

    const data = users.map((user) => {
      const investmentAmount = totals.get(String(user._id)) || 0;
      return {
        ...user,
        investmentAmount,
        crown: crownForInvestment(investmentAmount),
      };
    });

    return res.json({ success: true, data });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.setUserControl = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    const update = {};
    if (req.body?.roiStopped !== undefined) update.roiStopped = Boolean(req.body.roiStopped);
    if (req.body?.withdrawStopped !== undefined) {
      update.withdrawStopped = Boolean(req.body.withdrawStopped);
    }
    if (!Object.keys(update).length) {
      return res.status(400).json({ message: "Nothing to update" });
    }

    const user = await User.findByIdAndUpdate(id, update, { new: true }).select(
      "name email phone referralCode roiStopped withdrawStopped"
    );
    if (!user) return res.status(404).json({ message: "User not found" });

    const stoppedRoi = update.roiStopped === true;
    const resumedRoi = update.roiStopped === false;
    const stoppedWithdraw = update.withdrawStopped === true;
    const resumedWithdraw = update.withdrawStopped === false;
    let message = "User control updated";
    if (stoppedRoi) message = "ROI stopped for this user";
    else if (resumedRoi) message = "ROI resumed for this user";
    else if (stoppedWithdraw) message = "Withdrawal stopped for this user";
    else if (resumedWithdraw) message = "Withdrawal resumed for this user";

    return res.json({ message, user });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.getIncomeSettings = async (req, res) => {
  try {
    const settings = await getIncomeSettings();
    return res.json({ settings });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.updateIncomeSettings = async (req, res) => {
  try {
    const saved = await saveIncomeSettings(req.body || {});
    if (saved.error) return res.status(400).json({ message: saved.error });
    return res.json({
      message: "Saved. The new rate applies from today. Earlier payouts stay the same.",
      settings: saved.settings,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};
