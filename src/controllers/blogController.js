import mongoose from 'mongoose';
import Blog from '../models/Blog.js';
import { uploadBufferToCloudinary } from '../config/cloudinary.js';

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function ensureUniqueSlug(baseSlug) {
  const cleanBase = slugify(baseSlug) || `post-${Date.now()}`;
  const exists = await Blog.findOne({ slug: cleanBase }).lean();
  if (!exists) return cleanBase;
  return `${cleanBase}-${Date.now().toString(36)}`;
}

function normalizeParagraphs(content) {
  if (Array.isArray(content)) {
    return content.map((p) => String(p).trim()).filter(Boolean);
  }
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((p) => String(p).trim()).filter(Boolean);
        }
      } catch {
        // Fall through to newline splitting
      }
    }
    return trimmed
      .split(/\n\s*\n|\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean);
  }
  return [];
}

export async function getBlogs(_req, res, next) {
  try {
    const blogs = await Blog.find().sort({ createdAt: -1 }).lean();
    return res.json({ blogs });
  } catch (err) {
    return next(err);
  }
}

export async function getBlogBySlug(req, res, next) {
  try {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const blog = await Blog.findOne({ slug }).lean();
    if (!blog) {
      return res.status(404).json({ message: 'Blog post not found.' });
    }
    return res.json({ blog });
  } catch (err) {
    return next(err);
  }
}

export async function createBlog(req, res, next) {
  try {
    const {
      slug,
      title,
      category,
      excerpt,
      content,
      coverImage,
      videoUrl,
      author,
      readTime,
      date,
      metaTitle,
      metaDesc,
    } = req.body || {};

    const paragraphs = normalizeParagraphs(content);
    if (!title || !excerpt || paragraphs.length === 0) {
      return res.status(400).json({
        message: 'Title, excerpt, and content are required.',
      });
    }

    let resolvedCoverImage = typeof coverImage === 'string' ? coverImage.trim() : '';
    let resolvedVideoUrl = typeof videoUrl === 'string' ? videoUrl.trim() : '';

    const coverFile = req.files?.coverImage?.[0];
    if (coverFile) {
      const uploaded = await uploadBufferToCloudinary(coverFile.buffer, {
        folder: 'quora-builders/blogs',
        resourceType: 'image',
      });
      resolvedCoverImage = uploaded.secure_url;
    }

    const videoFile = req.files?.video?.[0];
    if (videoFile) {
      const uploaded = await uploadBufferToCloudinary(videoFile.buffer, {
        folder: 'quora-builders/blogs',
        resourceType: 'video',
      });
      resolvedVideoUrl = uploaded.secure_url;
    }

    const uniqueSlug = await ensureUniqueSlug(slug || title);

    const blog = await Blog.create({
      slug: uniqueSlug,
      title: String(title).trim(),
      category: category ? String(category).trim() : 'Engineering & Construction',
      excerpt: String(excerpt).trim(),
      content: paragraphs,
      coverImage:
        resolvedCoverImage ||
        'https://images.unsplash.com/photo-1503387762-592deb58ef4e?q=80&w=1200',
      videoUrl: resolvedVideoUrl,
      author: author ? String(author).trim() : req.admin?.name || 'Quora Builders Team',
      readTime: readTime ? String(readTime).trim() : '5 min read',
      date: date ? String(date).trim() : new Date().toISOString().slice(0, 10),
      metaTitle: metaTitle ? String(metaTitle).trim() : '',
      metaDesc: metaDesc ? String(metaDesc).trim() : '',
      createdBy: req.admin?._id || null,
    });

    return res.status(201).json({ blog });
  } catch (err) {
    return next(err);
  }
}

export async function deleteBlog(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid blog post ID.' });
    }
    const deleted = await Blog.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ message: 'Blog post not found.' });
    }
    return res.json({ message: 'Blog post deleted successfully.' });
  } catch (err) {
    return next(err);
  }
}
