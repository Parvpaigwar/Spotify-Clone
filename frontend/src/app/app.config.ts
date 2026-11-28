import { ApplicationConfig, provideBrowserGlobalErrorListeners, provideZoneChangeDetection } from '@angular/core';
import { provideIonicAngular } from '@ionic/angular/standalone';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZoneChangeDetection({ eventCoalescing: true }),
    // Ionic: platform detection + Capacitor integration. Ionic's global CSS is NOT loaded on purpose:
    // the page keeps the original style.css pixel for pixel (see src/angular-shell.css).
    provideIonicAngular({ mode: 'md' }),
  ],
};
