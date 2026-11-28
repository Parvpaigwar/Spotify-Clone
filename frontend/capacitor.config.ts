import type { CapacitorConfig } from '@capacitor/cli';

// Native app shell (Android / iOS) around the same Angular build that runs on the web.
const config: CapacitorConfig = {
  appId: 'com.parvpaigwar.marrow',
  appName: 'Marrow',
  webDir: 'dist/frontend/browser',
  backgroundColor: '#000000',
  server: {
    androidScheme: 'https',
  },
};

export default config;
