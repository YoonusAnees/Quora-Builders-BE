import { Router } from 'express';
import {
  approveAdmin,
  changePassword,
  deleteAdmin,
  forgotPassword,
  getMe,
  listAdmins,
  loginAdmin,
  registerAdmin,
  rejectAdmin,
  resetPassword,
  sendRegisterOtp,
  updateAdminRole,
  verifyResetOtp,
} from '../controllers/authController.js';
import { protectAdmin, requireSuperAdmin } from '../middleware/authMiddleware.js';

const router = Router();

// Registration with email OTP verification
router.post('/register/send-otp', sendRegisterOtp);
router.post('/send-register-otp', sendRegisterOtp);
router.post('/register', registerAdmin);

// Login
router.post('/login', loginAdmin);

// Password reset with email OTP
router.post('/forgot-password', forgotPassword);
router.post('/reset-password/send-otp', forgotPassword);
router.post('/verify-reset-otp', verifyResetOtp);
router.post('/reset-password/verify-otp', verifyResetOtp);
router.post('/reset-password', resetPassword);

// Authenticated admin profile & password update
router.get('/me', protectAdmin, getMe);
router.post('/change-password', protectAdmin, changePassword);

// Super Admin approval & sub-admin management
router.get('/admins', protectAdmin, requireSuperAdmin, listAdmins);
router.patch('/admins/:id/approve', protectAdmin, requireSuperAdmin, approveAdmin);
router.patch('/admins/:id/reject', protectAdmin, requireSuperAdmin, rejectAdmin);
router.patch('/admins/:id/role', protectAdmin, requireSuperAdmin, updateAdminRole);
router.delete('/admins/:id', protectAdmin, requireSuperAdmin, deleteAdmin);

export default router;
