import type { CapacitorConfig } from '@capacitor/cli';

// Native app shell (Android / iOS) around the same Angular build that runs on the web.
const config: CapacitorConfig = {
  appId: 'com.parvpaigwar.marrow',
  appName: 'Marrow Music',
  webDir: 'dist/frontend/browser',
  backgroundColor: '#000000',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    // Live web updates (core/live-update.ts): we decide when to download and switch (no Capgo cloud), nothing is
    // reported anywhere, a bundle that can't start is rolled back, and a new APK discards old bundles.
    CapacitorUpdater: {
      autoUpdate: false,
      statsUrl: '',
      channelUrl: '',
      updateUrl: '',
      resetWhenUpdate: true,
      appReadyTimeout: 10000,
      autoDeleteFailed: true,
      autoDeletePrevious: true,
    },
  },
};

export default config;
