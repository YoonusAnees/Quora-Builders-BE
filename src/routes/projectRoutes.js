import { Router } from 'express';
import {
  createProject,
  deleteProject,
  getProjectBySlug,
  getProjects,
  updateProjectStatus,
} from '../controllers/projectController.js';
import { protectAdmin } from '../middleware/authMiddleware.js';
import { uploadMedia } from '../middleware/uploadMiddleware.js';

const router = Router();

router.get('/', getProjects);
router.get('/:slug', getProjectBySlug);

router.post(
  '/',
  protectAdmin,
  uploadMedia.fields([
    { name: 'coverImage', maxCount: 1 },
    { name: 'galleryMedia', maxCount: 10 },
  ]),
  createProject
);

router.patch('/:id', protectAdmin, updateProjectStatus);
router.delete('/:id', protectAdmin, deleteProject);

export default router;
