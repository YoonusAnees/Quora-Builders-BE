import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import multer from 'multer';

import { connectDB } from './config/db.js';
import { configureCloudinary } from './config/cloudinary.js';
import authRoutes from './routes/authRoutes.js';
import projectRoutes from './routes/projectRoutes.js';
import blogRoutes from './routes/blogRoutes.js';

const app = express();
const PORT = process.env.PORT || 5000;

// Trust first proxy hop (Render, Railway, Nginx) so express-rate-limit reads client IP accurately
app.set('trust proxy', 1);

// 1. Security Headers via Helmet
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// 2. Strict CORS Configuration for quorabuilders.com + local dev (Vite 9000/5173/4173)
const defaultOrigins = [
  'https://www.quorabuilders.com',
  'https://quorabuilders.com',
  'http://localhost:9000',
  'http://127.0.0.1:9000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://172.20.10.3:9000'
];
const envOrigins = (process.env.CLIENT_URL || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const allowedOrigins = Array.from(new Set([...defaultOrigins, ...envOrigins]));

const corsOptions = {
  origin(origin, callback) {
    // Allow non-browser clients (Postman, curl, healthchecks) and whitelisted origins
    const normalizedOrigin = origin ? origin.replace(/\/+$/, '') : '';
    if (!origin || allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked origin: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// 3. Body Parsers
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// 4. Rate Limiting on Auth Routes
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many authentication attempts. Please try again later.' },
});

// 5. Routes
app.get('/', (_req, res) => {
  res.json({ ok: true, service: 'quora-builders-api' });
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'quora-builders-api' });
});

app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/blogs', blogRoutes);

// 6. 404 Handler
app.use((_req, res) => {
  res.status(404).json({ message: 'API endpoint not found.' });
});

// 7. Global Error Handler (including Multer, Mongoose & CORS errors)
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ message: `Upload error: ${err.message}` });
  }
  if (err?.message?.startsWith('CORS blocked')) {
    return res.status(403).json({ message: err.message });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Invalid JSON request body.' });
  }
  if (err?.name === 'ValidationError') {
    const firstMsg = Object.values(err.errors || {})[0]?.message || err.message;
    return res.status(400).json({ message: firstMsg });
  }
  if (err?.name === 'CastError') {
    return res.status(400).json({ message: 'Invalid identifier format.' });
  }
  if (err?.code === 11000) {
    return res.status(409).json({ message: 'A record with that unique value already exists.' });
  }
  const status = err.status || err.statusCode || 500;
  console.error('[API Error]', err);
  return res.status(status).json({
    message: err.message || 'Internal server error.',
  });
});

async function startServer() {
  configureCloudinary();
  await connectDB();
  app.listen(PORT, () => {
    console.log(`Quora Builders API listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start backend server:', err.message);
  process.exit(1);
});
