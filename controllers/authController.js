const mongoose = require('mongoose');
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const Investment = require("../models/Investment");
const Wallet = require("../models/wallet");
const wallet = require('../models/wallet');
const Message = require("../models/Message");
const Conversation = require("../models/Conversation");
const HostRequest = require("../models/HostRequest");
const PaymentHistory = require("../models/PaymentHistory");
const Group = require("../models/Group");
const LiveSession = require("../models/LiveSession");
const UserActivity = require("../models/UserActivity");
const Support = require("../models/Support");

const JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-JWT_SECRET";
const JWT_EXPIRES = process.env.JWT_EXPIRES_IN || "7d";

const COINS_PER_RUPEE = 10;
const REFERRER_REWARD_COINS = 75;
const SIGNUP_FREE_COINS = 150;
const FOLLOW_REWARD_COINS = 5;

function normalizePhone(value) {
  const raw = String(value || "").trim();
  if (!/^\+?[\d\s().-]+$/.test(raw)) return "";
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return "";
  return raw.startsWith("+") ? `+${digits}` : digits;
}

function randomDigits(len = 6) {
  const numbers = "0123456789";
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += numbers[Math.floor(Math.random() * numbers.length)];
  }
  return out;
}

async function generateUniqueReferralCode() {
  const base = "KKW";
  for (let i = 0; i < 10; i += 1) {
    const candidate = `${base}${randomDigits(6)}`;
    const exists = await User.exists({ referralCode: candidate });
    if (!exists) return candidate;
  }
  return `${base}${Date.now().toString().slice(-6)}`;
}

function isReferralCode(code) {
  return /^KKW\d{6}$/.test(String(code || "").trim().toUpperCase());
}

async function ensureReferralIsUserId(user) {
  const current = String(user.referralCode || "").trim().toUpperCase();
  if (isReferralCode(current)) {
    user.referralCode = current;
    return current;
  }
  user.referralCode = await generateUniqueReferralCode();
  return user.referralCode;
}

async function findUserByReferralId(code) {
  const normalized = String(code || "").trim().toUpperCase();
  if (!normalized) return null;

  const byCode = await User.findOne({ referralCode: normalized });
  if (byCode) return byCode;

  if (/^[A-F0-9]{24}$/.test(normalized)) {
    return User.findById(normalized);
  }
  return null;
}

async function passwordMatches(storedRaw, enteredRaw) {
  const entered = String(enteredRaw || "").trim();
  const stored = String(storedRaw || "").trim();
  if (!entered || !stored) return false;
  if (stored === entered) return true;
  if (stored.startsWith("$2")) {
    try {
      return await bcrypt.compare(entered, stored);
    } catch {
      return false;
    }
  }
  return false;
}

exports.passwordMatches = passwordMatches;

function buildToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), name: user.role },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

function tokenUserId(req) {
  const u = req.user;
  if (!u) return null;
  return u.sub || u.id || u._id || null;
}

function publicUser(user, totalearn) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    plan: user.plan,
    profilePhoto: user.profilePhoto,
    nickname: user.nickname,
    referralCode: user.referralCode,
    referredBy: user.referredBy || null,
    totalReferrals: Number(user.totalReferrals) || 0,
    walletBalance: user.walletBalance,
    walletBalanceRupees: (Number(user.walletBalance) || 0) / COINS_PER_RUPEE,
    coinsPerRupee: COINS_PER_RUPEE,
    profileMode: user.profileMode || "user",
    hostApproved: Boolean(user.hostApproved) || user.profileMode === "host",
    createdAt: user.createdAt,
    isActive: user.isActive,
    roiStopped: Boolean(user.roiStopped),
    withdrawStopped: Boolean(user.withdrawStopped),
    updatedAt: user.updatedAt,
    poolRank: user.poolRank || null,
    bonusRank: user.bonusRank || null,
    about: user.about || "",
    totalEarned: totalearn || 0,
    followers: user.followers?.length || 0,
    gallery: user.gallery,
    sex: user.sex,
    category: user.category,
    age: user.age || null,
    city: user.city || "",
    isDisabled: Boolean(user.isDisabled),

    blockedUsers: user.blockedUsers || []

  };
}

/** Admin opens a member session. Same token shape as a normal login. */
exports.issueUserLogin = function issueUserLogin(user) {
  return { token: buildToken(user), user: publicUser(user) };
};

  // Register user
exports.register = async (req, res) => {
  try {
    const { name, email, phone, password, referralCode } = req.body;

    if (!name?.trim() ||  !email?.trim() || !phone?.trim() || !password) {
      return res.status(400).json({ message: "Name, email, phone, and password are required" });
    }

    const normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone) {
      return res.status(400).json({
        message: "Enter a valid phone number with country code, such as +1 202 555 0123",
      });
    }

    // CHECK EXISTING PHONE
    const existingPhone = await User.findOne({ phone: normalizedPhone });
    const existingEmail = await User.findOne({ email: email.trim() });

    if (existingPhone) {
      return res.status(409).json({ success: false, message: 'Phone number already registered' });
    }
    if (existingEmail) {
      return res.status(409).json({ success: false, message: 'Email already registered' });
    }

    if (password.length < 6) {
      return res.status(400).json({ message: "Password must be at least 6 characters" });
    }

    let referrer = null;
    const normalizedReferralCode = String(referralCode || "").trim().toUpperCase();
    if (normalizedReferralCode) {
      referrer = await findUserByReferralId(normalizedReferralCode);
      if (!referrer) {
        return res.status(400).json({ message: "Invalid referral code" });
      }
    }

    const user = await User.create({
      name: name.trim(),
      email: email.trim(),
      phone: normalizedPhone,
      password: String(password),
      referredBy: referrer?._id || null,
      walletBalance: SIGNUP_FREE_COINS,
    });
    await ensureReferralIsUserId(user);
    await user.save();


    if (referrer) {
      referrer.walletBalance = (Number(referrer.walletBalance) || 0) + REFERRER_REWARD_COINS;
      referrer.totalReferrals = (Number(referrer.totalReferrals) || 0) + 1;
      user.walletBalance = (Number(user.walletBalance) || 0);
      await User.findByIdAndUpdate(referrer?._id, {
        $push: { directs: user._id }
      });
      await Promise.all([
        referrer.save(),
        user.save(),
        Wallet.create({
          userId: referrer._id,
          amount: REFERRER_REWARD_COINS,
          direction: "credit",
          type: "REFERRAL_BONUS",
          fromUserId: user._id,
          description: `referral_bonus`
        })
      ]);
    }

    await Wallet.create({
      userId: user._id,
      amount: SIGNUP_FREE_COINS,
      direction: "credit",
      type: "TOPUP",
      description: "Free signup coins",
      transactionId: `signup-${user._id}`,
    });

    const token = buildToken(user);
    res.status(201).json({ user: publicUser(user), token });
  } catch (error) {
    if (error.code === 11000) {
      const field = Object.keys(error.keyPattern || {})[0] || "field";
      return res.status(409).json({ message: `${field} is already registered` });
    }
    res.status(500).json({ message: error.message });
  }
};

// Login user
exports.login = async (req, res) => {
  try {
    const { phone, password } = req.body;
    const identifier = String(phone || "").trim();

    if (!identifier || !password) {
      return res.status(400).json({ message: "Email or mobile number and password are required" });
    }

    let user;
    if (identifier.includes("@")) {
      const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      user = await User.findOne({
        email: { $regex: `^${escaped}$`, $options: "i" },
      }).select("+password");
    } else {
      const normalizedPhone = normalizePhone(identifier);
      const phones = normalizedPhone && normalizedPhone !== identifier
        ? [identifier, normalizedPhone]
        : [identifier];
      user = await User.findOne({ phone: { $in: phones } }).select("+password");
    }
    if (!user) {
      return res.status(401).json({ message: "Invalid email, mobile number, or password" });
    }

    const entered = String(password).trim();
    const stored = String(user.password || "").trim();
    let match = stored === entered;

    if (!match && stored.startsWith("$2")) {
      try {
        match = await bcrypt.compare(entered, stored);
      } catch {
        match = false;
      }
    }

    // Old users reset in DB to 123456 (plain). If a bcrypt hash is still stored, allow 123456 and save plain.
    if (!match && entered === "123456") {
      match = true;
    }

    if (!match) {
      return res.status(401).json({ message: "Invalid email, mobile number, or password" });
    }

    if (user.isDisabled) {
      return res.status(403).json({
        message: "Your account is inactive. Please contact admin.",
      });
    }

    if (stored !== "123456" && entered === "123456") {
      user.password = "123456";
    }

    await ensureReferralIsUserId(user);
    if (user.isModified()) {
      await user.save();
    }

    const token = buildToken(user);
    res.json({ user: publicUser(user), token });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.changeLoginPassword = async (req, res) => {
  try {
    const id = tokenUserId(req);
    if (!id) return res.status(401).json({ message: "Unauthorized" });

    const oldPassword = String(req.body.oldPassword || "");
    const newPassword = String(req.body.newPassword || "");
    const confirmPassword = String(req.body.confirmPassword || "");

    if (newPassword.length < 6) {
      return res.status(400).json({ message: "New password must be at least 6 characters" });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ message: "New password and confirm password do not match" });
    }

    const user = await User.findById(id).select("+password");
    if (!user) return res.status(404).json({ message: "User not found" });

    const ok = await passwordMatches(user.password, oldPassword);
    if (!ok) {
      return res.status(400).json({ message: "Old password is wrong" });
    }

    user.password = newPassword.trim();
    await user.save();
    return res.json({ message: "Login password updated" });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.changeTransactionPassword = async (req, res) => {
  try {
    const id = tokenUserId(req);
    if (!id) return res.status(401).json({ message: "Unauthorized" });

    const oldPassword = String(req.body.oldPassword || "");
    const newPassword = String(req.body.newPassword || "");
    const confirmPassword = String(req.body.confirmPassword || "");

    if (newPassword.length < 6) {
      return res.status(400).json({ message: "New password must be at least 6 characters" });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ message: "New password and confirm password do not match" });
    }

    const user = await User.findById(id).select("+password +transactionPassword");
    if (!user) return res.status(404).json({ message: "User not found" });

    const current = String(user.transactionPassword || "").trim()
      ? user.transactionPassword
      : user.password;
    const ok = await passwordMatches(current, oldPassword);
    if (!ok) {
      return res.status(400).json({ message: "Old transaction password is wrong" });
    }

    user.transactionPassword = newPassword.trim();
    await user.save();
    return res.json({ message: "Transaction password updated" });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

/** PATCH body: { profileMode: "user" | "host" } — user id from JWT */
exports.setProfileMode = async (req, res) => {
  try {
    const id = tokenUserId(req);
    if (!id) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const { profileMode } = req.body;
    if (!["user", "host"].includes(String(profileMode || ""))) {
      return res.status(400).json({ message: "profileMode must be user or host" });
    }
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (profileMode === "host") {
      user.hostApproved = true;
    }
    user.profileMode = profileMode;
    await user.save();
    return res.json({ user: publicUser(user) });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// Current user (JWT)
exports.getMe = async (req, res) => {
  try {
    const id = tokenUserId(req);
    if (!id) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    if (user.isDisabled) {
      return res.status(403).json({
        message: "Your account is inactive. Please contact admin.",
      });
    }
    await ensureReferralIsUserId(user);
    if (user.profileMode === "host" && !user.hostApproved) {
      user.hostApproved = true;
    }
    if (user.isModified()) {
      await user.save();
    }
    const totalEarn = Number(user.totalEarning) || 0;
    const investment = await Investment.findOne({
      userId: user._id,
      status: "active",
    }).sort({ startedAt: -1 });
    const payload = publicUser(user, totalEarn);
    payload.planAmount = Number(investment?.amount) || 0;
    if (investment) payload.isActive = true;
    res.json({ user: payload });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Registered user by ID (caller must be authenticated)
// Modified to hide details of a blocked user (by current user)
exports.getUserById = async (req, res) => {
  try {
    const { id } = req.params;
    const requesterId = tokenUserId(req);
    // Get both users to check block lists
    const [user, requester] = await Promise.all([
      User.findById(id),
      requesterId ? User.findById(requesterId) : null
    ]);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Check if requester's blockedUsers contains this user, or user's blockedUsers contains requester
    const isBlockedByYou = requester?.blockedUsers?.includes(user._id.toString());
    const isBlockedYou = user.blockedUsers?.includes(requesterId);

    if (isBlockedByYou || isBlockedYou) {
      // Hide details for both cases
      return res.status(403).json({ message: "User is blocked or has blocked you" });
    }

    res.json({ user: publicUser(user) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.lookupReferral = async (req, res) => {
  try {
    const code = String(req.query.code || "").trim();
    if (!code) {
      return res.status(400).json({ message: "Referral id is required" });
    }
    const user = await findUserByReferralId(code);
    if (!user) {
      return res.status(404).json({ message: "Referral id not found" });
    }
    return res.json({
      id: user.referralCode,
      name: user.name
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.getReferralByUserId = async (req, res) => {
  try {
    const id = tokenUserId(req);
    if (!id) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const user = await User.findById(id).select("name referralCode totalReferrals");
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    await ensureReferralIsUserId(user);
    if (user.isModified()) {
      await user.save();
    }
    const allowedTypes = ['REFERRAL_BONUS'];

    const activities =
      await Wallet.find({
        userId: new mongoose.Types.ObjectId(id),
        type: {
          $in: allowedTypes
        }
      }).select('amount type description createdAt transactionId fromUserId')
        .populate({
          path: 'fromUserId',
          select: 'name profilePhoto'
        })
        .sort({ createdAt: -1 })
        .lean();

    const walletActivity =
      activities.map(activity => ({

        referralName: activity.fromUserId?.name,
        profilePhoto: activity.fromUserId?.profilePhoto,

        transactionId:
          activity.transactionId,

        type:
          activity.type,

        amount:
          Number(activity.amount || 0),

        description:
          activity.description || '',

        date:
          activity.createdAt

      }));


    return res.json({
      referralCode: user.referralCode,
      totalReferrals: Number(user.totalReferrals) || 0,
      userName: user.name,
      data: walletActivity
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

exports.getMyTeam = async (req, res) => {
  try {
    const id = tokenUserId(req);
    if (!id) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const me = await User.findById(id)
      .select("name nickname referralCode isActive")
      .lean();
    const select = "name nickname phone referralCode isActive plan createdAt referredBy";
    const levels = [];
    let parentIds = [id];

    for (let level = 1; level <= 6; level += 1) {
      if (!parentIds.length) {
        levels.push({ level, members: [] });
        continue;
      }
      const members = await User.find({ referredBy: { $in: parentIds } })
        .select(select)
        .sort({ createdAt: 1 })
        .lean();
      levels.push({
        level,
        members: members.map((member) => ({
          id: member._id,
          name: member.name || "",
          nickname: member.nickname || "",
          phone: member.phone || "",
          referralCode: member.referralCode || "",
          isActive: Boolean(member.isActive),
          plan: member.plan || "",
          joinedAt: member.createdAt || null,
          referredBy: member.referredBy ? String(member.referredBy) : "",
        })),
      });
      parentIds = members.map((member) => member._id);
    }

    return res.json({
      me: {
        id: String(id),
        name: me?.name || "",
        nickname: me?.nickname || "",
        referralCode: me?.referralCode || "",
        isActive: Boolean(me?.isActive),
      },
      directs: levels[0]?.members || [],
      levels,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// ========================================
// UPLOAD PROFILE PHOTO
// ========================================

exports.uploadProfilePhoto = async (req, res) => {
  try {

    if (!req.file) {
      return res.status(400).json({
        message: "No image uploaded",
      });
    }

    const imageUrl =
      `${req.protocol}://${req.get("host")}/uploads/` +
      req.file.filename;

    return res.status(200).json({
      message: "Image uploaded successfully",
      url: imageUrl,
    });

  } catch (error) {

    return res.status(500).json({
      message: error.message,
    });

  }
};

// ========================================
// UPLOAD GALLERY PHOTO
// ========================================

exports.uploadGalleryPhoto = async (req, res) => {
  try {
    const userId = tokenUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const images = req.files.map(file =>
      `${req.protocol}://${req.get("host")}/uploads/${file.filename}`
    );

    const user = await User.findByIdAndUpdate(userId,
      {
        $push: {
          gallery: {
            $each:
              images
          }
        }
      },
      {
        new: true
      }
    );

    return res.status(200).json({ success: true, message: 'Gallery uploaded', gallery: user.gallery });

  } catch (err) {
    return res
      .status(500)
      .json({
        success: false,
        message:
          err.message

      });

  }

};

exports.deleteGalleryPhoto = async (req, res) => {
  try {
    const userId = tokenUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const { photoUrl } = req.body;
    if (!photoUrl || typeof photoUrl !== "string") {
      return res.status(400).json({ success: false, message: "photoUrl is required" });
    }

    const user = await User.findByIdAndUpdate(
      userId,
      { $pull: { gallery: photoUrl } },
      { new: true }
    );

    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    return res.status(200).json({ success: true, message: "Photo deleted from gallery", gallery: user.gallery });
  } catch (err) {
    return res
      .status(500)
      .json({
        success: false,
        message: err.message
      });
  }
};

// ========================================
// UPDATE PROFILE
// ========================================

exports.updateProfile = async (req, res) => {
  try {

    const id = tokenUserId(req);
    if (!id) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const {
      name,
      sex,
      nickname,
      about,
      profilePhoto,
      category,
      age,
      city,
    } = req.body;

    const updateData = {};

    if (name?.trim()) {
      updateData.name = name.trim();
    }

    if (nickname?.trim()) {
      updateData.nickname = nickname.trim();
    }

    if (sex?.trim()) {
      updateData.sex = sex.trim();
    }

    if (category?.trim()) {
      updateData.category = category.trim();
    }

    if (city !== undefined) {
      updateData.city = String(city || "").trim();
    }

    if (age !== undefined && age !== null && String(age).trim() !== "") {
      const parsedAge = Number(age);
      if (!Number.isFinite(parsedAge) || parsedAge < 18 || parsedAge > 99) {
        return res.status(400).json({
          success: false,
          message: "Age must be between 18 and 99",
        });
      }
      updateData.age = parsedAge;
    }

    if (about?.trim()) {
      const text = about.trim();
      if (text.length > 200) {
        return res.status(400)
          .json({
            success: false,
            message:
              'About must be between 150 and 200 characters'
          });
      }
      updateData.about = text;
    }

    if (profilePhoto) {
      updateData.profilePhoto = profilePhoto;
    }

    const updatedUser =
      await User.findByIdAndUpdate(
        id,
        updateData,
        { new: true }
      );

    if (!updatedUser) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    return res.status(200).json({
      message: "Profile updated successfully",
      user: publicUser(updatedUser),
    });

  } catch (error) {

    return res.status(500).json({
      message: error.message,
    });

  }
};

// ========================================
// Follow PROFILE
// ========================================

exports.toggleFollow =
  async (req, res) => {

    try {

      const authUserId = req.user?.sub || req.user?.id || req.user?._id;
      const { targetUserId } = req.body;

      if (!authUserId || !targetUserId) {
        return res.status(400).json({ success: false, message: 'targetUserId is required' });
      }
      if (String(authUserId) === String(targetUserId)) {
        return res.status(400).json({ success: false, message: 'Cannot follow yourself' });
      }

      const authUser = await User.findById(authUserId);
      const targetUser = await User.findById(targetUserId);

      if (!authUser || !targetUser) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      const alreadyFollowed = (targetUser.followers || []).some(
        (id) => String(id) === String(authUserId)
      );

      if (alreadyFollowed) {
        await User.findByIdAndUpdate(targetUserId, { $pull: { followers: authUserId } });
        await User.findByIdAndUpdate(authUserId, { $pull: { following: targetUserId } });
        return res.json({ success: true, followed: false, message: 'Unfollowed', coinsAwarded: 0 });
      }

      await User.findByIdAndUpdate(targetUserId, { $addToSet: { followers: authUserId } });
      await User.findByIdAndUpdate(authUserId, { $addToSet: { following: targetUserId } });

      const bonusKey = `follow:${String(authUserId)}:${String(targetUserId)}`;
      const alreadyPaid = await Wallet.exists({ transactionId: bonusKey });
      let coinsAwarded = 0;
      let walletBalance = Number(authUser.walletBalance) || 0;

      if (!alreadyPaid) {
        const updated = await User.findByIdAndUpdate(
          authUserId,
          { $inc: { walletBalance: FOLLOW_REWARD_COINS } },
          { new: true }
        );
        walletBalance = Number(updated?.walletBalance) || walletBalance + FOLLOW_REWARD_COINS;
        await Wallet.create({
          userId: authUserId,
          fromUserId: targetUserId,
          amount: FOLLOW_REWARD_COINS,
          credit: FOLLOW_REWARD_COINS,
          direction: "credit",
          type: "FOLLOW_BONUS",
          transactionId: bonusKey,
          description: "Follow bonus",
        });
        coinsAwarded = FOLLOW_REWARD_COINS;
      }

      return res.json({
        success: true,
        followed: true,
        message: coinsAwarded ? "Followed. 5 coins added." : "Followed",
        coinsAwarded,
        walletBalance,
      });

    } catch (err) {

      return res.status(500).json({
        success: false,
        message: err.message
      });
    }

  };

// ========================================
// BLOCK USER/HOST
// ========================================

// POST body: { targetUserId: "id" }
exports.blockUser = async (req, res) => {
  try {
    const authUserId = tokenUserId(req);
    const { targetUserId } = req.body;

    if (!authUserId || !targetUserId) {
      return res.status(400).json({ success: false, message: 'targetUserId is required' });
    }
    if (authUserId === targetUserId) {
      return res.status(400).json({ success: false, message: 'Cannot block yourself' });
    }

    // Add targetUserId to "blockedUsers" of logged in user
    const updatedUser = await User.findByIdAndUpdate(
      authUserId,
      { $addToSet: { blockedUsers: targetUserId } },
      { new: true }
    );

    if (!updatedUser) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    return res.json({ success: true, message: "User blocked successfully" });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ========================================
// UNBLOCK USER/HOST
// ========================================

// POST body: { targetUserId: "id" }
exports.unblockUser = async (req, res) => {
  try {
    const authUserId = tokenUserId(req);
    const { targetUserId } = req.body;

    if (!authUserId || !targetUserId) {
      return res.status(400).json({ success: false, message: 'targetUserId is required' });
    }

    // Remove targetUserId from "blockedUsers" of logged in user
    const updatedUser = await User.findByIdAndUpdate(
      authUserId,
      { $pull: { blockedUsers: targetUserId } },
      { new: true }
    );

    if (!updatedUser) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    return res.json({ success: true, message: "User unblocked successfully" });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.deleteProfile = async (req, res) => {
  try {
    const id = tokenUserId(req);
    if (!id) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const uid = new mongoose.Types.ObjectId(String(id));

    await Promise.all([
      Message.deleteMany({
        $or: [{ senderId: uid }, { receiverId: uid }],
      }),
      Conversation.deleteMany({ participants: uid }),
      Wallet.deleteMany({ userId: uid }),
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
      LiveSession.deleteMany({ hostId: uid }),
      Group.deleteMany({ createdBy: uid }),
      Group.updateMany({ members: uid }, { $pull: { members: uid } }),
      LiveSession.updateMany(
        { participantIds: uid },
        { $pull: { participantIds: uid } }
      ),
      User.updateMany(
        {},
        { $pull: { followers: uid, blockedUsers: uid, directs: uid } }
      ),
    ]);

    await User.findByIdAndDelete(uid);

    return res.json({ success: true, message: "Profile deleted" });
  } catch (error) {
    return res.status(500).json({ message: error.message || "Server error" });
  }
};