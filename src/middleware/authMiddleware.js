import jwt from 'jsonwebtoken';
import Admin from '../models/Admin.js';

export function normalizeRole(role) {
  return role === 'admin' ? 'super_admin' : role;
}

export function getEffectiveStatus(admin) {
  if (!admin) return 'pending';
  if (admin.status) return admin.status;
  return admin.role === 'admin' ? 'approved' : 'pending';
}

export async function protectAdmin(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Authentication required. Please sign in.' });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({ message: 'Authentication token is missing.' });
    }

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      return res.status(500).json({ message: 'Server JWT_SECRET is not configured.' });
    }

    const decoded = jwt.verify(token, jwtSecret);
    const admin = await Admin.findById(decoded.id).select('-password');
    if (!admin) {
      return res.status(401).json({ message: 'Admin account no longer exists.' });
    }

    const status = getEffectiveStatus(admin);
    if (status !== 'approved') {
      return res.status(403).json({
        message:
          status === 'rejected'
            ? 'Your admin access has been rejected or revoked.'
            : 'Your account is pending approval by a Super Admin.',
      });
    }

    admin.role = normalizeRole(admin.role);
    admin.status = status;
    req.admin = admin;
    return next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Session expired. Please sign in again.' });
    }
    return res.status(401).json({ message: 'Invalid authentication token.' });
  }
}

export function requireSuperAdmin(req, res, next) {
  if (!req.admin || normalizeRole(req.admin.role) !== 'super_admin') {
    return res.status(403).json({
      message: 'Super Admin privileges are required to perform this action.',
    });
  }
  return next();
}
