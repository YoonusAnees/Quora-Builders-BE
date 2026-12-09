import jwt from 'jsonwebtoken';
import Admin from '../models/Admin.js';

function signToken(adminId) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured in .env');
  }
  return jwt.sign({ id: adminId }, secret, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
}

export async function registerAdmin(req, res, next) {
  try {
    const { name, email, password, registrationKey } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({ message: 'Name, email, and password are required.' });
    }

    if (String(password).length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }

    const requiredKey = (process.env.ADMIN_REGISTRATION_KEY || '').trim();
    if (requiredKey && registrationKey !== requiredKey) {
      return res.status(403).json({ message: 'Invalid admin registration key.' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    const existing = await Admin.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ message: 'An admin account with this email already exists.' });
    }

    const admin = await Admin.create({
      name: String(name).trim(),
      email: normalizedEmail,
      password: String(password),
    });

    const token = signToken(admin._id);
    return res.status(201).json({
      token,
      admin: {
        id: admin._id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
      },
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

    const token = signToken(admin._id);
    return res.json({
      token,
      admin: {
        id: admin._id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export function getMe(req, res) {
  return res.json({ admin: req.admin });
}
