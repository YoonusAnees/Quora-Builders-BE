import mongoose from 'mongoose';
import Project from '../models/Project.js';
import { uploadBufferToCloudinary } from '../config/cloudinary.js';

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function ensureUniqueSlug(baseSlug) {
  const cleanBase = slugify(baseSlug) || `project-${Date.now()}`;
  const exists = await Project.findOne({ slug: cleanBase }).lean();
  if (!exists) return cleanBase;
  return `${cleanBase}-${Date.now().toString(36)}`;
}

function parseJsonOrArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function parseOptionalNumber(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeGalleryItems(gallery) {
  return parseJsonOrArray(gallery)
    .map((item) => {
      if (typeof item === 'string') {
        const url = item.trim();
        if (!url) return null;
        const isVideo = /\.(mp4|webm|mov|m4v)(\?|$)|youtube\.com|youtu\.be|vimeo\.com|\/video\/upload\//i.test(url);
        return { type: isVideo ? 'video' : 'image', url, poster: '', caption: '' };
      }
      if (!item || typeof item !== 'object') return null;
      const url = typeof item.url === 'string' ? item.url.trim() : '';
      if (!url) return null;
      return {
        type: item.type === 'video' ? 'video' : 'image',
        url,
        poster: typeof item.poster === 'string' ? item.poster.trim() : '',
        caption: typeof item.caption === 'string' ? item.caption.trim() : '',
      };
    })
    .filter(Boolean);
}

export async function getProjects(_req, res, next) {
  try {
    const projects = await Project.find().sort({ createdAt: -1 }).lean();
    return res.json({ projects });
  } catch (err) {
    return next(err);
  }
}

export async function getProjectBySlug(req, res, next) {
  try {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const project = await Project.findOne({ slug }).lean();
    if (!project) {
      return res.status(404).json({ message: 'Project not found.' });
    }
    return res.json({ project });
  } catch (err) {
    return next(err);
  }
}

export async function createProject(req, res, next) {
  try {
    const {
      slug,
      title,
      location,
      category,
      status,
      area,
      floors,
      bedrooms,
      bathrooms,
      duration,
      year,
      image,
      gallery,
      description,
      servicesProvided,
      challenge,
      solution,
      metaTitle,
      metaDesc,
    } = req.body || {};

    if (!title || !location || !description) {
      return res.status(400).json({
        message: 'Title, location, and description are required.',
      });
    }

    let coverImageUrl = typeof image === 'string' ? image.trim() : '';

    // Handle cover image uploaded via Multer -> Cloudinary
    const coverFile = req.files?.coverImage?.[0];
    if (coverFile) {
      const uploaded = await uploadBufferToCloudinary(coverFile.buffer, {
        folder: 'quora-builders/projects',
        resourceType: 'image',
      });
      coverImageUrl = uploaded.secure_url;
    }

    // Parse pre-uploaded gallery entries (e.g. from frontend Cloudinary uploader or URL list)
    const parsedGallery = normalizeGalleryItems(gallery);

    // Handle gallery media files (images & videos) uploaded via Multer -> Cloudinary
    const galleryFiles = req.files?.galleryMedia || [];
    for (const file of galleryFiles) {
      const isVideo = file.mimetype?.startsWith('video/');
      const uploaded = await uploadBufferToCloudinary(file.buffer, {
        folder: 'quora-builders/projects',
        resourceType: isVideo ? 'video' : 'image',
      });
      parsedGallery.push({
        type: isVideo ? 'video' : 'image',
        url: uploaded.secure_url,
        caption: file.originalname.replace(/\.[^.]+$/, ''),
      });
    }

    if (!coverImageUrl && parsedGallery.length > 0) {
      const firstImage = parsedGallery.find((item) => item.type === 'image');
      coverImageUrl = firstImage?.url || parsedGallery[0].url;
    }

    if (!coverImageUrl) {
      return res.status(400).json({
        message: 'A cover image (file upload or Cloudinary URL) is required.',
      });
    }

    const uniqueSlug = await ensureUniqueSlug(slug || `${title}-${location}`);

    const normalizedStatus =
      String(status || '').trim().toLowerCase() === 'ongoing' ? 'Ongoing' : 'Completed';

    const project = await Project.create({
      slug: uniqueSlug,
      title: String(title).trim(),
      location: String(location).trim(),
      category: category ? String(category).trim() : 'Residential',
      status: normalizedStatus,
      area: area ? String(area).trim() : '',
      floors: floors ? String(floors).trim() : '',
      bedrooms: parseOptionalNumber(bedrooms),
      bathrooms: parseOptionalNumber(bathrooms),
      duration: duration ? String(duration).trim() : '',
      year: year ? String(year).trim() : String(new Date().getFullYear()),
      metaTitle: metaTitle ? String(metaTitle).trim() : '',
      metaDesc: metaDesc ? String(metaDesc).trim() : '',
      image: coverImageUrl,
      gallery: parsedGallery,
      description: String(description).trim(),
      servicesProvided: parseJsonOrArray(servicesProvided),
      challenge: challenge ? String(challenge).trim() : '',
      solution: solution ? String(solution).trim() : '',
      createdBy: req.admin?._id || null,
    });

    return res.status(201).json({ project });
  } catch (err) {
    return next(err);
  }
}

export async function updateProjectStatus(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid project ID.' });
    }
    const rawStatus = String(req.body?.status || '').trim().toLowerCase();
    const status = rawStatus === 'ongoing' ? 'Ongoing' : 'Completed';
    const updated = await Project.findByIdAndUpdate(
      req.params.id,
      { status },
      { new: true, runValidators: true }
    );
    if (!updated) {
      return res.status(404).json({ message: 'Project not found.' });
    }
    return res.json({ project: updated });
  } catch (err) {
    return next(err);
  }
}

export async function deleteProject(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid project ID.' });
    }
    const deleted = await Project.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ message: 'Project not found.' });
    }
    return res.json({ message: 'Project deleted successfully.' });
  } catch (err) {
    return next(err);
  }
}
