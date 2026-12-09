import multer from 'multer';

const storage = multer.memoryStorage();

function mediaFileFilter(_req, file, cb) {
  const isImage = file.mimetype?.startsWith('image/');
  const isVideo = file.mimetype?.startsWith('video/');

  if (isImage || isVideo) {
    return cb(null, true);
  }
  return cb(new Error(`Unsupported file type "${file.mimetype}". Only images and videos are allowed.`));
}

export const uploadMedia = multer({
  storage,
  fileFilter: mediaFileFilter,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB max per file (supports project walkthrough videos)
    files: 12,
  },
});
