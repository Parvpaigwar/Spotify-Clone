// Public build-time settings. Filled from .env by scripts/env.mjs.
import { generatedEnv } from './env.generated';

export const environment = {
  cloudinaryCloudName: generatedEnv.cloudinaryCloudName as string, // VITE_CLOUDINARY_CLOUD_NAME
  apiBase: ((generatedEnv as any).apiBase as string) || 'http://localhost:8000/api/v1', // MARROW_API_URL (Django /api/v1)
  youtubeApiKey: ((generatedEnv as any).youtubeApiKey as string) || '', // VITE_YOUTUBE_API_KEY (web mode only)
};
