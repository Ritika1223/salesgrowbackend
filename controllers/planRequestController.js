const PlanRequest = require("../models/PlanRequest");
const User = require("../models/User");
const Investment = require("../models/Investment");
const mailer = require("../helper/mailer");
const { PLANS, investmentAmountError } = require("../helper/rules");
const { activatePlanPurchase } = require("./packageController");
const { acceptInvestment, topupInvestment } = require("../services/investmentService");
const { passwordMatches } = require("./authController");

function tokenUserId(req) {
  const u = req.user;
  if (!u) return null;
  return u.sub || u.id || u._id || null;
}

exports.createPlanRequest = async (req, res) => {
  try {
    const userId = tokenUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const user = await User.findById(userId).select("+password +transactionPassword");
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const enteredTxPassword = String(req.body.transactionPassword || "");
    const currentTxPassword = String(user.transactionPassword || "").trim()
      ? user.transactionPassword
      : user.password;
    const txOk = await passwordMatches(currentTxPassword, enteredTxPassword);
    if (!txOk) {
      return res.status(400).json({ message: "Wrong transaction password" });
    }

    const pending = await PlanRequest.findOne({ userId, status: "pending" });
    if (pending) {
      return res.status(409).json({
        message:
          "Your request is already pending. Admin typically confirms within 20 minutes.",
        data: pending,
      });
    }

    const activeInvestment = await Investment.findOne({
      userId,
      status: "active",
      endsAt: { $gt: new Date() },
    }).select("amount");
    const isTopup = Boolean(activeInvestment);

    const planName = String(req.body.planName || "INVEST").trim().toUpperCase();
    const plan = PLANS[planName];
    const isInvestment = planName === "INVEST" || !plan;
    if (!isInvestment && !plan) {
      return res.status(400).json({ message: "Invalid plan" });
    }

    const name = String(req.body.name || user.name || "").trim();
    const email = String(req.body.email || user.email || "").trim().toLowerCase();
    const transactionId = String(req.body.transactionId || "").trim();
    const remark = String(req.body.remark || "").trim();
    const upiId = String(req.body.upiId || "").trim();
    const amount = Number(req.body.amount);

    if (!name) {
      return res.status(400).json({ message: "Name is required" });
    }
    if (!email) {
      return res.status(400).json({ message: "Email ID is mandatory" });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ message: "Enter a valid amount" });
    }
    if (isInvestment) {
      const amountError = investmentAmountError(amount);
      if (amountError) {
        return res.status(400).json({ message: amountError });
      }
    } else if (Number(plan.price) !== amount) {
      return res.status(400).json({
        message: `Amount must be $${plan.price} for ${planName}`,
      });
    }
    if (!transactionId) {
      return res.status(400).json({ message: "Transaction ID is required" });
    }

    const request = await PlanRequest.create({
      userId,
      planName: isInvestment ? "INVEST" : planName,
      name,
      email,
      amount,
      transactionId,
      remark,
      upiId,
      attachment: req.file ? `/uploads/${req.file.filename}` : "",
      status: "pending",
      kind: isInvestment && isTopup ? "topup" : "invest",
    });

    await Promise.allSettled([
      mailer.notifyAdminNewPlanRequest(request),
      mailer.notifyUserPlanRequestReceived(email, name, planName),
    ]);

    return res.status(201).json({
      message: isInvestment && isTopup
        ? "Top-up request sent. After admin confirms payment, your investment increases. Daily income on the new total starts after 12:00 PM on the next income day."
        : "Admin will contact you as soon as possible.",
      kind: isInvestment && isTopup ? "topup" : "invest",
      currentAmount: Number(activeInvestment?.amount || 0),
      data: request,
    });
  } catch (err) {
    return res.status(500).json({ message: err.message || "Server error" });
  }
};

exports.getMyPlanRequests = async (req, res) => {
  try {
    const userId = tokenUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const list = await PlanRequest.find({ userId }).sort({ createdAt: -1 });
    return res.json({ data: list });
  } catch (err) {
    return res.status(500).json({ message: err.message || "Server error" });
  }
};

exports.getMyPlanRequest = async (req, res) => {
  try {
    const userId = tokenUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const latest = await PlanRequest.findOne({ userId }).sort({ createdAt: -1 });
    return res.json({ data: latest || null });
  } catch (err) {
    return res.status(500).json({ message: err.message || "Server error" });
  }
};

exports.listPlanRequests = async (req, res) => {
  try {
    const requests = await PlanRequest.find()
      .populate("userId", "name email phone plan isActive hostApproved referralCode")
      .sort({ createdAt: -1 });
    return res.json({ data: requests });
  } catch (err) {
    return res.status(500).json({ message: err.message || "Server error" });
  }
};

exports.updatePlanRequestStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const status = String(req.body.status || "").toLowerCase();
    const adminNote = req.body.adminNote;

    if (!["approved", "rejected"].includes(status)) {
      return res.status(400).json({ message: "Status must be approved or rejected" });
    }

    const request = await PlanRequest.findById(id);
    if (!request) {
      return res.status(404).json({ message: "Request not found" });
    }
    if (request.status !== "pending") {
      return res.status(400).json({
        message: `This request is already ${request.status}`,
      });
    }

    let approvedAsTopup = false;
    if (status === "approved") {
      const activeInvestment = await Investment.findOne({
        userId: request.userId,
        status: "active",
        endsAt: { $gt: new Date() },
      }).select("_id");
      approvedAsTopup = request.planName === "INVEST" && Boolean(activeInvestment);
      if (approvedAsTopup) {
        const topped = await topupInvestment(request.userId, request.amount, { creditCoins: true });
        if (!topped.success) {
          return res.status(400).json({
            message: topped.message || "Could not top up investment",
          });
        }
      } else if (request.planName === "INVEST") {
        const activated = await acceptInvestment(request.userId, request.amount, request._id);
        if (!activated.success) {
          return res.status(400).json({
            message: activated.message || "Could not accept investment",
          });
        }
      } else {
        const activated = await activatePlanPurchase(request.userId, request.planName);
        if (!activated.success) {
          return res.status(400).json({
            message: activated.message || "Could not activate plan",
          });
        }
      }
    }

    request.status = status;
    if (adminNote !== undefined) request.adminNote = String(adminNote);
    request.reviewedAt = new Date();
    await request.save();

    if (status === "approved") {
      await mailer.notifyUserPlanApproved(
        request.email,
        request.name,
        request.planName
      );
    } else {
      await mailer.notifyUserPlanRejected(
        request.email,
        request.name,
        request.adminNote
      );
    }

    const populated = await PlanRequest.findById(id).populate(
      "userId",
      "name email phone plan isActive hostApproved referralCode"
    );

    return res.json({
      message:
        status === "approved"
          ? approvedAsTopup
            ? "Investment top-up accepted. Daily income uses the new total after 12:00 PM on the next income day."
            : "Investment accepted. Wallet income has been credited."
          : "Request rejected. User has been emailed.",
      data: populated,
    });
  } catch (err) {
    return res.status(500).json({ message: err.message || "Server error" });
  }
};
