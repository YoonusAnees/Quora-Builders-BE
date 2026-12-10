import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import Otp from '../models/Otp.js';
import { getEffectiveStatus, normalizeRole } from '../middleware/authMiddleware.js';
import {
  sendAccountStatusEmail,
  sendPasswordChangedEmail,
  sendPasswordResetOtpEmail,
  sendPendingApprovalNoticeToSuperAdmins,
  sendRegistrationOtpEmail,
} from '../services/emailService.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

function getOtpExpiresMinutes() {
  const parsed = Number(process.env.OTP_EXPIRES_MINUTES);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.round(parsed) : 10;
}

function signToken(adminId) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured in .env');
  }
  return jwt.sign({ id: adminId }, secret, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
}

function formatAdmin(admin) {
  return {
    id: admin._id,
    name: admin.name,
    email: admin.email,
    role: normalizeRole(admin.role),
    status: getEffectiveStatus(admin),
    isEmailVerified: Boolean(admin.isEmailVerified ?? (admin.role === 'admin')),
    approvedAt: admin.approvedAt || null,
    rejectionReason: admin.rejectionReason || '',
    createdAt: admin.createdAt,
  };
}

function generateSixDigitOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashOtp(email, purpose, otp) {
  const secret = process.env.JWT_SECRET || 'quora-builders-otp-fallback';
  return crypto
    .createHmac('sha256', secret)
    .update(`${email}:${purpose}:${String(otp).trim()}`)
    .digest('hex');
}

function hashesEqual(a, b) {
  const bufA = Buffer.from(String(a), 'hex');
  const bufB = Buffer.from(String(b), 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function issueOtpRecord(email, purpose) {
  const existingOtp = await Otp.findOne({ email, purpose });
  if (existingOtp && existingOtp.lastSentAt) {
    const elapsedMs = Date.now() - existingOtp.lastSentAt.getTime();
    if (elapsedMs < OTP_RESEND_COOLDOWN_MS) {
      const waitSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsedMs) / 1000);
      const err = new Error(`Please wait ${waitSeconds}s before requesting another OTP.`);
      err.status = 429;
      throw err;
    }
  }

  const expiresMinutes = getOtpExpiresMinutes();
  const otp = generateSixDigitOtp();
  const otpHash = hashOtp(email, purpose, otp);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiresMinutes * 60 * 1000);

  await Otp.findOneAndUpdate(
    { email, purpose },
    {
      email,
      purpose,
      otpHash,
      attempts: 0,
      lastSentAt: now,
      expiresAt,
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return { otp, expiresMinutes };
}

async function verifyOtpRecord(email, purpose, otp, { consume = true } = {}) {
  const record = await Otp.findOne({ email, purpose });
  if (!record) {
    const err = new Error('OTP has not been requested or has expired. Please request a new code.');
    err.status = 400;
    throw err;
  }

  if (record.expiresAt.getTime() <= Date.now()) {
    await Otp.deleteOne({ _id: record._id });
    const err = new Error('OTP has expired. Please request a new code.');
    err.status = 400;
    throw err;
  }

  if (record.attempts >= MAX_OTP_ATTEMPTS) {
    await Otp.deleteOne({ _id: record._id });
    const err = new Error('Too many invalid OTP attempts. Please request a new code.');
    err.status = 429;
    throw err;
  }

  const candidateHash = hashOtp(email, purpose, otp);
  if (!hashesEqual(record.otpHash, candidateHash)) {
    record.attempts += 1;
    if (record.attempts >= MAX_OTP_ATTEMPTS) {
      await Otp.deleteOne({ _id: record._id });
      const err = new Error('Too many invalid OTP attempts. Please request a new code.');
      err.status = 429;
      throw err;
    }
    await record.save();
    const err = new Error('Invalid OTP code.');
    err.status = 400;
    throw err;
  }

  if (consume) {
    await Otp.deleteOne({ _id: record._id });
  }
}

export async function sendRegisterOtp(req, res, next) {
  try {
    const { email, name, registrationKey } = req.body || {};

    if (!email) {
      return res.status(400).json({ message: 'Email address is required.' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }

    const requiredKey = (process.env.ADMIN_REGISTRATION_KEY || '').trim();
    if (requiredKey && registrationKey !== requiredKey) {
      return res.status(403).json({ message: 'Invalid admin registration key.' });
    }

    const existing = await Admin.findOne({ email: normalizedEmail }).lean();
    if (existing) {
      return res.status(409).json({ message: 'An admin account with this email already exists.' });
    }

    const { otp, expiresMinutes } = await issueOtpRecord(normalizedEmail, 'register');
    try {
      await sendRegistrationOtpEmail({
        to: normalizedEmail,
        name: name ? String(name).trim() : '',
        otp,
        expiresMinutes,
      });
    } catch (mailErr) {
      await Otp.deleteOne({ email: normalizedEmail, purpose: 'register' }).catch(() => {});
      throw mailErr;
    }

    return res.json({
      message: 'Verification OTP sent to your email address.',
      expiresInMinutes: expiresMinutes,
    });
  } catch (err) {
    return next(err);
  }
}

export async function registerAdmin(req, res, next) {
  try {
    const { name, email, password, otp, registrationKey } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({ message: 'Name, email, and password are required.' });
    }

    if (!otp) {
      return res.status(400).json({
        message: 'Email verification OTP is required. Please request an OTP first.',
        code: 'OTP_REQUIRED',
      });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }

    if (String(password).length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }

    const requiredKey = (process.env.ADMIN_REGISTRATION_KEY || '').trim();
    if (requiredKey && registrationKey !== requiredKey) {
      return res.status(403).json({ message: 'Invalid admin registration key.' });
    }

    const existing = await Admin.findOne({ email: normalizedEmail }).lean();
    if (existing) {
      return res.status(409).json({ message: 'An admin account with this email already exists.' });
    }

    await verifyOtpRecord(normalizedEmail, 'register', otp, { consume: true });

    const superAdminCount = await Admin.countDocuments({
      role: { $in: ['super_admin', 'admin'] },
    });
    const configuredSuperEmail = (process.env.SUPER_ADMIN_EMAIL || '').toLowerCase().trim();
    const isInitialSuperAdmin =
      superAdminCount === 0 &&
      (!configuredSuperEmail || normalizedEmail === configuredSuperEmail);

    const admin = await Admin.create({
      name: String(name).trim(),
      email: normalizedEmail,
      password: String(password),
      role: isInitialSuperAdmin ? 'super_admin' : 'sub_admin',
      status: isInitialSuperAdmin ? 'approved' : 'pending',
      isEmailVerified: true,
      approvedAt: isInitialSuperAdmin ? new Date() : null,
    });

    if (isInitialSuperAdmin) {
      const token = signToken(admin._id);
      return res.status(201).json({
        token,
        pendingApproval: false,
        message: 'Super Admin account created and verified.',
        admin: formatAdmin(admin),
      });
    }

    const superAdmins = await Admin.find({
      role: { $in: ['super_admin', 'admin'] },
      status: { $ne: 'rejected' },
    })
      .select('name email')
      .lean();

    sendPendingApprovalNoticeToSuperAdmins({
      superAdmins,
      subAdmin: { name: admin.name, email: admin.email },
    }).catch((err) => {
      console.warn('[Brevo] Failed to notify Super Admins of pending registration:', err.message);
    });

    return res.status(201).json({
      pendingApproval: true,
      message: 'Email verified. Your Sub-Admin account is pending approval by a Super Admin.',
      admin: formatAdmin(admin),
    });
  } catch (err) {
    return next(err);
  }
}

export async function loginAdmin(req, res, next) {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required.' });
    }

    const admin = await Admin.findOne({ email: String(email).toLowerCase().trim() }).select(
      '+password'
    );
    if (!admin) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const isMatch = await admin.comparePassword(String(password));
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const status = getEffectiveStatus(admin);
    if (status === 'pending') {
      return res.status(403).json({
        message: 'Your account is pending approval by a Super Admin.',
        status: 'pending',
      });
    }
    if (status === 'rejected') {
      return res.status(403).json({
        message: admin.rejectionReason
          ? `Your account registration was rejected: ${admin.rejectionReason}`
          : 'Your account registration was rejected by a Super Admin.',
        status: 'rejected',
      });
    }

    const token = signToken(admin._id);
    return res.json({
      token,
      admin: formatAdmin(admin),
    });
  } catch (err) {
    return next(err);
  }
}

export async function forgotPassword(req, res, next) {
  try {
    const { email } = req.body || {};
    if (!email) {
      return res.status(400).json({ message: 'Email address is required.' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }

    const admin = await Admin.findOne({ email: normalizedEmail }).select('name email status role').lean();
    if (!admin) {
      return res.json({
        message: 'If an account with that email exists, a password reset OTP has been sent.',
      });
    }

    const { otp, expiresMinutes } = await issueOtpRecord(normalizedEmail, 'reset_password');
    try {
      await sendPasswordResetOtpEmail({
        to: normalizedEmail,
        name: admin.name,
        otp,
        expiresMinutes,
      });
    } catch (mailErr) {
      await Otp.deleteOne({ email: normalizedEmail, purpose: 'reset_password' }).catch(() => {});
      throw mailErr;
    }

    return res.json({
      message: 'If an account with that email exists, a password reset OTP has been sent.',
      expiresInMinutes: expiresMinutes,
    });
  } catch (err) {
    return next(err);
  }
}

export async function verifyResetOtp(req, res, next) {
  try {
    const { email, otp } = req.body || {};
    if (!email || !otp) {
      return res.status(400).json({ message: 'Email address and OTP code are required.' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }

    await verifyOtpRecord(normalizedEmail, 'reset_password', otp, { consume: false });
    return res.json({
      valid: true,
      message: 'OTP verified. You can now set a new password.',
    });
  } catch (err) {
    return next(err);
  }
}

export async function resetPassword(req, res, next) {
  try {
    const { email, otp, newPassword, password } = req.body || {};
    const resolvedPassword = newPassword ?? password;

    if (!email || !otp || !resolvedPassword) {
      return res.status(400).json({
        message: 'Email, OTP code, and new password are required.',
      });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }

    if (String(resolvedPassword).length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }

    const admin = await Admin.findOne({ email: normalizedEmail }).select('+password');
    if (!admin) {
      return res.status(400).json({ message: 'Invalid or expired password reset request.' });
    }

    await verifyOtpRecord(normalizedEmail, 'reset_password', otp, { consume: true });

    admin.password = String(resolvedPassword);
    await admin.save();

    sendPasswordChangedEmail({ to: admin.email, name: admin.name }).catch((err) => {
      console.warn('[Brevo] Failed to send password changed confirmation:', err.message);
    });

    return res.json({
      message: 'Password reset successfully. You can now sign in with your new password.',
    });
  } catch (err) {
    return next(err);
  }
}

export async function changePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        message: 'Current password and new password are required.',
      });
    }

    if (String(newPassword).length < 6) {
      return res.status(400).json({ message: 'New password must be at least 6 characters.' });
    }

    const admin = await Admin.findById(req.admin._id).select('+password');
    if (!admin) {
      return res.status(404).json({ message: 'Admin account not found.' });
    }

    const isMatch = await admin.comparePassword(String(currentPassword));
    if (!isMatch) {
      return res.status(401).json({ message: 'Current password is incorrect.' });
    }

    admin.password = String(newPassword);
    await admin.save();

    sendPasswordChangedEmail({ to: admin.email, name: admin.name }).catch((err) => {
      console.warn('[Brevo] Failed to send password changed confirmation:', err.message);
    });

    return res.json({ message: 'Password updated successfully.' });
  } catch (err) {
    return next(err);
  }
}

export function getMe(req, res) {
  return res.json({ admin: formatAdmin(req.admin) });
}

export async function listAdmins(req, res, next) {
  try {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const admins = await Admin.find().sort({ createdAt: -1 }).lean();

    const formatted = admins
      .map(formatAdmin)
      .filter((item) => (!statusFilter ? true : item.status === statusFilter));

    return res.json({ admins: formatted });
  } catch (err) {
    return next(err);
  }
}

export async function approveAdmin(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid admin ID.' });
    }

    const target = await Admin.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ message: 'Admin account not found.' });
    }

    target.role = normalizeRole(target.role);
    target.status = 'approved';
    target.approvedBy = req.admin._id;
    target.approvedAt = new Date();
    target.rejectionReason = '';
    await target.save();

    sendAccountStatusEmail({
      to: target.email,
      name: target.name,
      approved: true,
    }).catch((err) => {
      console.warn('[Brevo] Failed to send approval email:', err.message);
    });

    return res.json({
      message: `${target.name} has been approved.`,
      admin: formatAdmin(target),
    });
  } catch (err) {
    return next(err);
  }
}

export async function rejectAdmin(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid admin ID.' });
    }

    if (String(req.params.id) === String(req.admin._id)) {
      return res.status(400).json({ message: 'You cannot reject your own account.' });
    }

    const target = await Admin.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ message: 'Admin account not found.' });
    }

    if (normalizeRole(target.role) === 'super_admin') {
      return res.status(400).json({
        message: 'Cannot reject a Super Admin account. Demote their role first if needed.',
      });
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    target.role = normalizeRole(target.role);
    target.status = 'rejected';
    target.rejectionReason = reason;
    await target.save();

    sendAccountStatusEmail({
      to: target.email,
      name: target.name,
      approved: false,
      reason,
    }).catch((err) => {
      console.warn('[Brevo] Failed to send rejection email:', err.message);
    });

    return res.json({
      message: `${target.name} has been rejected.`,
      admin: formatAdmin(target),
    });
  } catch (err) {
    return next(err);
  }
}

export async function updateAdminRole(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid admin ID.' });
    }

    const nextRole = typeof req.body?.role === 'string' ? req.body.role.trim() : '';
    if (!['super_admin', 'sub_admin'].includes(nextRole)) {
      return res.status(400).json({ message: 'Role must be either "super_admin" or "sub_admin".' });
    }

    const target = await Admin.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ message: 'Admin account not found.' });
    }

    if (getEffectiveStatus(target) !== 'approved') {
      return res.status(400).json({ message: 'Approve the account before changing its role.' });
    }

    if (normalizeRole(target.role) === 'super_admin' && nextRole !== 'super_admin') {
      const superAdminCount = await Admin.countDocuments({
        role: { $in: ['super_admin', 'admin'] },
        status: { $ne: 'rejected' },
      });
      if (superAdminCount <= 1) {
        return res.status(400).json({
          message: 'At least one active Super Admin is required.',
        });
      }
    }

    target.role = nextRole;
    await target.save();

    return res.json({
      message: `Updated ${target.name} role to ${nextRole}.`,
      admin: formatAdmin(target),
    });
  } catch (err) {
    return next(err);
  }
}

export async function deleteAdmin(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid admin ID.' });
    }

    if (String(req.params.id) === String(req.admin._id)) {
      return res.status(400).json({ message: 'You cannot delete your own account.' });
    }

    const target = await Admin.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ message: 'Admin account not found.' });
    }

    if (normalizeRole(target.role) === 'super_admin') {
      const superAdminCount = await Admin.countDocuments({
        role: { $in: ['super_admin', 'admin'] },
        status: { $ne: 'rejected' },
      });
      if (superAdminCount <= 1) {
        return res.status(400).json({
          message: 'Cannot delete the only Super Admin account.',
        });
      }
    }

    await target.deleteOne();
    return res.json({ message: 'Admin account deleted successfully.' });
  } catch (err) {
    return next(err);
  }
}
