const User = require("../models/User");
const Wallet = require("../models/wallet");
const Investment = require("../models/Investment");
const { creditWallet } = require("./mlmSercive");
const {
  INVESTMENT,
  percentForLevel,
  investmentAmountError,
  salaryForQualification,
  coinsForUsdt,
} = require("../helper/rules");
const { getIncomeSettings } = require("../helper/incomeSettings");

function roundMoney(value) {
  return Math.round(Number(value) * 100) / 100;
}

function dayKey(date) {
  return new Date(date).toISOString().slice(0, 10);
}

function istDayKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function nextIncomeDayKey(date = new Date()) {
  const [year, month, day] = istDayKey(date).split("-").map(Number);
  const cursor = new Date(Date.UTC(year, month - 1, day + 1));
  for (let i = 0; i < 7; i += 1) {
    const weekday = cursor.getUTCDay();
    if (weekday >= 1 && weekday <= 6) return cursor.toISOString().slice(0, 10);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return cursor.toISOString().slice(0, 10);
}

function earningBase(row, now = new Date()) {
  const today = istDayKey(now);
  const held = Number(row.roiBase);
  if (row.roiBaseUntil && today < row.roiBaseUntil && Number.isFinite(held)) {
    return held;
  }
  return Number(row.amount);
}

function monthKey(date) {
  return dayKey(date).slice(0, 7);
}

function isRoiDay(date) {
  const day = new Date(date).getDay();
  return day >= 1 && day <= 6;
}

function isSameLocalDay(a, b) {
  const left = new Date(a);
  const right = new Date(b);
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

async function creditedToday(userId, date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const rows = await Wallet.find({
    userId,
    direction: "credit",
    createdAt: { $gte: start, $lt: end },
    type: { $in: ["SELF_INCOME", "DIRECT_INCOME", "LEVEL_INCOME", "ROI_TO_ROI", "SALARY_INCOME"] },
  }).select("amount");
  return rows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
}

async function creditCapped(userId, payload, date) {
  const already = await creditedToday(userId, date);
  const room = INVESTMENT.dailyCap - already;
  if (room <= 0) return { success: true, skipped: true };
  const amount = roundMoney(Math.min(payload.amount, room));
  if (amount <= 0) return { success: true, skipped: true };
  return creditWallet(userId, { ...payload, amount });
}

async function acceptInvestment(userId, amount, requestId) {
  const paid = Number(amount);
  const amountError = investmentAmountError(paid);
  if (amountError) {
    return { success: false, message: amountError };
  }

  const user = await User.findById(userId);
  if (!user) return { success: false, message: "User not found" };

  const active = await Investment.findOne({ userId, status: "active", endsAt: { $gt: new Date() } });
  if (active) {
    return { success: false, message: "This user already has an active 365 day investment" };
  }

  const startedAt = new Date();
  const endsAt = new Date(startedAt);
  endsAt.setDate(endsAt.getDate() + INVESTMENT.durationDays);

  const investment = await Investment.create({
    userId,
    requestId,
    amount: paid,
    principal: paid,
    startedAt,
    endsAt,
    status: "active",
  });

  user.isActive = true;
  user.plan = "INVEST";
  user.teamBusiness = Number(user.teamBusiness || 0) + paid;
  await user.save();

  const coins = coinsForUsdt(paid);
  if (coins > 0) {
    const coinCredit = await creditWallet(userId, {
      amount: coins,
      type: "BUY_COIN",
      direction: "credit",
      description: `Fund received $${paid} → ${coins} coins`,
      transactionId: `${investment._id}-COINS`,
    });
    if (!coinCredit.success) {
      return { success: false, message: coinCredit.message || "Could not credit coins" };
    }
  }

  const incomeSettings = await getIncomeSettings();
  let sponsorId = user.referredBy;
  for (let level = 1; sponsorId; level += 1) {
    const sponsor = await User.findById(sponsorId);
    if (!sponsor) break;
    sponsor.teamBusiness = Number(sponsor.teamBusiness || 0) + paid;
    await sponsor.save();

    const directPercent = percentForLevel(incomeSettings.levels, level);
    if (directPercent) {
      const isDirect = level === 1;
      await creditCapped(sponsor._id, {
        amount: roundMoney((paid * directPercent) / 100),
        type: isDirect ? "DIRECT_INCOME" : "LEVEL_INCOME",
        direction: "credit",
        fromUserId: userId,
        level,
        description: isDirect ? "Direct income" : `Level income level ${level}`,
        transactionId: `${investment._id}-${isDirect ? "DIRECT" : "LEVEL"}-${level}-${sponsor._id}`,
      }, startedAt);
    }
    sponsorId = sponsor.referredBy;
  }

  return { success: true, investment };
}

async function topupInvestment(userId, amount, options = {}) {
  const add = roundMoney(amount);
  if (!Number.isFinite(add) || add <= 0) {
    return { success: false, message: "Enter an amount greater than 0" };
  }

  const user = await User.findById(userId);
  if (!user) return { success: false, message: "User not found" };

  const investment = await Investment.findOne({
    userId,
    status: "active",
    endsAt: { $gt: new Date() },
  });
  if (!investment) {
    return { success: false, message: "This user has no active investment" };
  }

  const previous = roundMoney(investment.amount);
  const today = istDayKey(new Date());
  const currentEarning = roundMoney(earningBase(investment, new Date()));
  const total = roundMoney(previous + add);
  const effectiveOn = nextIncomeDayKey(new Date());

  if (!investment.roiBaseUntil || today >= investment.roiBaseUntil) {
    investment.roiBase = currentEarning;
    investment.roiBaseUntil = effectiveOn;
  }

  investment.amount = total;
  investment.principal = roundMoney(Number(investment.principal || previous) + add);
  await investment.save();

  user.teamBusiness = roundMoney(Number(user.teamBusiness || 0) + add);
  user.isActive = true;
  if (!user.plan) user.plan = "INVEST";
  await user.save();

  const seen = new Set([String(user._id)]);
  let sponsorId = user.referredBy;
  while (sponsorId && !seen.has(String(sponsorId))) {
    seen.add(String(sponsorId));
    const sponsor = await User.findById(sponsorId).select("referredBy teamBusiness");
    if (!sponsor) break;
    sponsor.teamBusiness = roundMoney(Number(sponsor.teamBusiness || 0) + add);
    await sponsor.save();
    sponsorId = sponsor.referredBy;
  }

  if (options.creditCoins) {
    const coins = coinsForUsdt(add);
    if (coins > 0) {
      await creditWallet(userId, {
        amount: coins,
        type: "BUY_COIN",
        direction: "credit",
        description: `Fund top-up $${add} → ${coins} coins`,
        transactionId: `${investment._id}-TOPUP-COINS-${Date.now()}`,
      });
    }
  }

  return {
    success: true,
    previous,
    added: add,
    total,
    earningNow: roundMoney(investment.roiBase),
    earningUntil: investment.roiBaseUntil,
  };
}

async function payTeamOnRoi(investorId, roi, investmentId, key, date, teamLevels) {
  const investor = await User.findById(investorId).select("referredBy");
  let sponsorId = investor?.referredBy;
  for (let level = 1; level <= 21 && sponsorId; level += 1) {
    const sponsor = await User.findById(sponsorId).select("referredBy roiStopped");
    if (!sponsor) break;
    if (sponsor.roiStopped) {
      sponsorId = sponsor.referredBy;
      continue;
    }
    const teamPercent = percentForLevel(teamLevels, level);
    if (teamPercent) {
      await creditCapped(sponsor._id, {
        amount: roundMoney((roi * teamPercent) / 100),
        type: "ROI_TO_ROI",
        direction: "credit",
        fromUserId: investorId,
        level,
        description: `ROI to ROI income level ${level} (${teamPercent}% of ROI)`,
        transactionId: `${investmentId}-TEAM-${level}-${key}`,
      }, date);
    }
    sponsorId = sponsor.referredBy;
  }
}

async function payDailyRoi(row, now) {
  const investor = await User.findById(row.userId).select("roiStopped");
  if (investor?.roiStopped) return;
  const key = dayKey(now);
  if (row.lastRoiOn === key) return;
  // ROI starts the day after the investment is accepted. A new percent applies only to payouts from the day it is saved.
  if (row.startedAt && isSameLocalDay(row.startedAt, now)) return;
  const settings = await getIncomeSettings();
  const roiPercent = Number(settings.roiPercent);
  const roi = roundMoney((earningBase(row, now) * roiPercent) / 100);
  const credit = await creditCapped(row.userId, {
    amount: roi,
    type: "SELF_INCOME",
    direction: "credit",
    description: `${roiPercent}% daily ROI (USD)`,
    transactionId: `${row._id}-ROI-${key}`,
  }, now);
  if (credit.success && !credit.skipped) {
    await payTeamOnRoi(row.userId, roi, row._id, key, now, settings.roiToRoi);
    row.lastRoiOn = key;
    await row.save();
  }
}

async function monthlySalary(userId) {
  const [selfRows, user] = await Promise.all([
    Investment.find({ userId, status: "active" }).select("amount"),
    User.findById(userId).select("directs"),
  ]);
  const self = selfRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const directs = user?.directs?.length
    ? await User.find({ _id: { $in: user.directs } }).select("teamBusiness")
    : [];
  const settings = await getIncomeSettings();
  return salaryForQualification(
    self,
    directs.map((direct) => direct.teamBusiness),
    settings.salary
  );
}

async function runDailyInvestmentIncome(now = new Date()) {
  if (!isRoiDay(now)) return { success: true, skipped: true };
  const key = dayKey(now);
  const rows = await Investment.find({ status: "active", endsAt: { $gt: now } });

  for (const row of rows) {
    if (row.roiBaseUntil && istDayKey(now) >= row.roiBaseUntil) {
      row.roiBase = null;
      row.roiBaseUntil = "";
    }
    if (row.lastRoiOn !== key) {
      await payDailyRoi(row, now);
    }

    const month = monthKey(now);
    if (row.lastSalaryOn !== month) {
      const salary = await monthlySalary(row.userId);
      if (salary > 0) {
        const paid = await creditCapped(row.userId, {
          amount: salary,
          type: "SALARY_INCOME",
          direction: "credit",
          description: "Monthly salary",
          transactionId: `${row._id}-SALARY-${month}`,
        }, now);
        if (paid.success && !paid.skipped) row.lastSalaryOn = month;
      }
    }

    await row.save();
  }

  await Investment.updateMany(
    { status: "active", endsAt: { $lte: now } },
    { $set: { status: "closed" } }
  );

  return { success: true };
}

module.exports = { acceptInvestment, topupInvestment, runDailyInvestmentIncome };
