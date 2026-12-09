import { Router } from 'express';
import {
  createBlog,
  deleteBlog,
  getBlogBySlug,
  getBlogs,
} from '../controllers/blogController.js';
import { protectAdmin } from '../middleware/authMiddleware.js';
import { uploadMedia } from '../middleware/uploadMiddleware.js';

const router = Router();

router.get('/', getBlogs);
router.get('/:slug', getBlogBySlug);

router.post(
  '/',
  protectAdmin,
  uploadMedia.fields([
    { name: 'coverImage', maxCount: 1 },
    { name: 'video', maxCount: 1 },
  ]),
  createBlog
);

router.delete('/:id', protectAdmin, deleteBlog);

export default router;
