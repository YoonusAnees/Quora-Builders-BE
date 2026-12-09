import mongoose from 'mongoose';

const blogSchema = new mongoose.Schema(
  {
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    title: {
      type: String,
      required: [true, 'Blog title is required'],
      trim: true,
    },
    category: {
      type: String,
      default: 'Engineering & Construction',
      trim: true,
    },
    excerpt: {
      type: String,
      required: [true, 'Blog excerpt is required'],
      trim: true,
    },
    content: {
      type: [String],
      required: [true, 'Blog content is required'],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length > 0,
        message: 'At least one content paragraph is required',
      },
    },
    coverImage: {
      type: String,
      default: 'https://images.unsplash.com/photo-1503387762-592deb58ef4e?q=80&w=1200',
      trim: true,
    },
    videoUrl: {
      type: String,
      default: '',
      trim: true,
    },
    author: {
      type: String,
      default: 'Quora Builders Engineering Team',
      trim: true,
    },
    readTime: {
      type: String,
      default: '5 min read',
      trim: true,
    },
    date: {
      type: String,
      default: () => new Date().toISOString().slice(0, 10),
    },
    metaTitle: { type: String, default: '', trim: true },
    metaDesc: { type: String, default: '', trim: true },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
    },
  },
  { timestamps: true }
);

export default mongoose.model('Blog', blogSchema);
