import mongoose from 'mongoose';

const galleryItemSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['image', 'video'],
      default: 'image',
    },
    url: {
      type: String,
      required: true,
      trim: true,
    },
    poster: {
      type: String,
      default: '',
      trim: true,
    },
    caption: {
      type: String,
      default: '',
      trim: true,
    },
  },
  { _id: false }
);

const projectSchema = new mongoose.Schema(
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
      required: [true, 'Project title is required'],
      trim: true,
    },
    location: {
      type: String,
      required: [true, 'Project location is required'],
      trim: true,
    },
    category: {
      type: String,
      default: 'Residential',
      trim: true,
    },
    status: {
      type: String,
      enum: ['Completed', 'Ongoing'],
      default: 'Completed',
    },
    status: {
      type: String,
      enum: ['Completed', 'Ongoing'],
      default: 'Completed',
      trim: true,
    },
    area: { type: String, default: '', trim: true },
    floors: { type: String, default: '', trim: true },
    bedrooms: { type: Number, default: null },
    bathrooms: { type: Number, default: null },
    duration: { type: String, default: '', trim: true },
    year: { type: String, default: () => String(new Date().getFullYear()), trim: true },
    metaTitle: { type: String, default: '', trim: true },
    metaDesc: { type: String, default: '', trim: true },
    image: {
      type: String,
      required: [true, 'Cover image URL is required'],
      trim: true,
    },
    gallery: {
      type: [galleryItemSchema],
      default: [],
    },
    description: {
      type: String,
      required: [true, 'Project description is required'],
      trim: true,
    },
    servicesProvided: {
      type: [String],
      default: [],
    },
    challenge: { type: String, default: '', trim: true },
    solution: { type: String, default: '', trim: true },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
    },
  },
  { timestamps: true }
);

export default mongoose.model('Project', projectSchema);
