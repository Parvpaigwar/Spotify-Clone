// Public build-time settings. Filled from .env by scripts/env.mjs.
import { generatedEnv } from './env.generated';

export const environment = {
  cloudinaryCloudName: generatedEnv.cloudinaryCloudName as string, // VITE_CLOUDINARY_CLOUD_NAME
  apiBase: ((generatedEnv as any).apiBase as string) || 'http://localhost:8000/api/v1', // MARROW_API_URL (Django /api/v1)
  youtubeApiKey: ((generatedEnv as any).youtubeApiKey as string) || '', // VITE_YOUTUBE_API_KEY (web mode only)
  // MARROW_RECIPE_URL: remote client recipe (core/device/remote-recipe.ts); 'off' disables it
  recipeUrl: (((generatedEnv as any).recipeUrl as string) || 'https://raw.githubusercontent.com/Parvpaigwar/Spotify-Clone/main/marrow-recipe.json').replace(/^off$/i, ''),
  // MARROW_RELEASES_URL: latest release for the native update checker (core/update-check.ts)
  releasesUrl: ((generatedEnv as any).releasesUrl as string) || 'https://api.github.com/repos/Parvpaigwar/Spotify-Clone/releases/latest',
  // MARROW_GOOGLE_CLIENT_ID: the Web OAuth client id for "Continue with Google" ('' = no Google button)
  googleClientId: ((generatedEnv as any).googleClientId as string) || '',
  appVersion: ((generatedEnv as any).appVersion as string) || '0.0.0', // package.json "version"
};
