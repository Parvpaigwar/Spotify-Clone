// "Continue with Google" (sign in AND sign up; the server makes the account the first time: backend
// services/google_auth.py, POST auth/google {idToken}). Google already verified the email, so there is no code step
// and a new account gets the 3 starter playlists right away.
// Where the Google ID token comes from:
// - Website: Google Identity Services (https://accounts.google.com/gsi/client, loaded only when a Google button is
//   on screen). Its OFFICIAL button is rendered (filled_black / pill / "Continue with Google": brand rules, and GIS
//   only hands out ID tokens through its own button or One Tap). Until the script is there, a look-alike placeholder.
// - Android app: GIS doesn't work in a WebView, so the local Capacitor plugin MarrowGoogle
//   (android/app/src/main/java/com/parvpaigwar/marrow/auth/MarrowGooglePlugin.java) runs Android's Credential
//   Manager "Sign in with Google" with serverClientId = the same Web client id (so `aud` = the Web client id).
//   An older APK running a newer web bundle (OTA) has no plugin: then no button.
// - iOS: not supported (no button).
// Client id: MARROW_GOOGLE_CLIENT_ID (scripts/env.mjs → environment.googleClientId); the server's /config
// `googleSignIn` false (no GOOGLE_CLIENT_IDS there) hides the button too.
import { Injectable, computed, inject, signal } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { environment } from '../../environments/environment';
import { AccountService } from './account.service';
import { ApiError } from './ytmusic';
import { LibraryActionsService } from '../browse/library-actions.service';
import { ToastService } from '../ui/toast.service';

interface MarrowGooglePlugin {
  signIn(o: { serverClientId: string }): Promise<{ idToken: string }>;
}
const MarrowGoogle = registerPlugin<MarrowGooglePlugin>('MarrowGoogle');

const GSI_SRC = 'https://accounts.google.com/gsi/client';

declare global {
  interface Window {
    google?: any;
  }
}

@Injectable({ providedIn: 'root' })
export class GoogleSignInService {
  private readonly account = inject(AccountService);
  private readonly actions = inject(LibraryActionsService);
  private readonly toast = inject(ToastService);

  readonly clientId = environment.googleClientId;
  readonly native = Capacitor.isNativePlatform();
  /** Show a Google button at all? */
  readonly available = computed(() => {
    if (!this.clientId || this.account.config()?.googleSignIn === false) return false;
    if (!this.native) return true;
    return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('MarrowGoogle');
  });
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** Website: the GIS script is loaded and initialized (the official button can be drawn). */
  readonly gisReady = signal(false);

  private gisLoading: Promise<void> | null = null;

  /** Website: load + initialize GIS once, then draw the official button into `el`. Resolves false if it failed. */
  async renderButton(el: HTMLElement, hostWidth = 0): Promise<boolean> {
    try {
      await this.loadGis();
    } catch {
      return false;
    }
    if (!el.isConnected) return false;
    el.replaceChildren();
    const width = Math.max(200, Math.min(400, Math.round(hostWidth || 320)));
    window.google.accounts.id.renderButton(el, {
      type: 'standard', theme: 'filled_black', size: 'large', text: 'continue_with', shape: 'pill',
      logo_alignment: 'center', width,
    });
    return true;
  }

  /** The placeholder / native button. Website: only reached while GIS is missing (blocked, offline). */
  async start(): Promise<void> {
    if (this.busy()) return;
    this.error.set(null);
    if (!this.native) {
      this.busy.set(true);
      try {
        await this.loadGis(); // the button components now draw Google's own button (gisReady)
      } catch {
        this.error.set("Google sign-in couldn't load. Check your connection (or an ad blocker) and try again.");
      } finally {
        this.busy.set(false);
      }
      return;
    }
    this.busy.set(true);
    try {
      const { idToken } = await MarrowGoogle.signIn({ serverClientId: this.clientId });
      await this.finish(idToken);
    } catch (e) {
      this.error.set(this.nativeMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  private loadGis(): Promise<void> {
    if (this.gisReady()) return Promise.resolve();
    this.gisLoading ??= new Promise<void>((resolve, reject) => {
      const ready = () => {
        window.google.accounts.id.initialize({
          client_id: this.clientId,
          callback: (r: { credential?: string }) => {
            if (r?.credential) void this.finishWeb(r.credential);
          },
          ux_mode: 'popup',
          auto_select: false,
          cancel_on_tap_outside: true,
          context: 'signin',
        });
        this.gisReady.set(true);
        resolve();
      };
      if (window.google?.accounts?.id) return ready();
      const s = document.createElement('script');
      s.src = GSI_SRC;
      s.async = true;
      s.onload = () => (window.google?.accounts?.id ? ready() : reject(new Error('GIS missing')));
      s.onerror = () => reject(new Error('GIS failed'));
      document.head.appendChild(s);
    }).catch((e) => {
      this.gisLoading = null; // a later tap tries again
      document.querySelector(`script[src="${GSI_SRC}"]`)?.remove();
      throw e;
    });
    return this.gisLoading;
  }

  private async finishWeb(idToken: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.finish(idToken);
    } catch (e) {
      this.error.set(this.serverMessage(e as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  private async finish(idToken: string): Promise<void> {
    let res;
    try {
      res = await this.account.loginWithGoogle(idToken);
    } catch (e) {
      throw Object.assign(new Error(this.serverMessage(e as ApiError)), { friendly: true });
    }
    if (res.starterPlaylists.length) {
      this.actions.refreshPlaylists();
      this.toast.showToast('emailVerified');
    }
  }

  private nativeMessage(e: unknown): string {
    const err = e as { code?: string; message?: string; friendly?: boolean };
    if (err?.friendly) return err.message || 'Something went wrong. Try again.';
    switch (err?.code) {
      case 'CANCELED':
        return ''; // the listener closed Google's sheet: nothing to say
      case 'NO_ACCOUNT':
        return 'No Google account on this phone. Add one in Android settings, or sign up with a username.';
      case 'NOT_CONFIGURED':
        return "Google sign-in isn't set up for this app version yet. Use your username and password.";
      default:
        return "Google sign-in didn't work. Try again, or use your username and password.";
    }
  }

  private serverMessage(e: ApiError): string {
    switch (e?.code) {
      case 'GOOGLE_DISABLED':
        return "Google sign-in isn't available right now. Use your username and password.";
      case 'GOOGLE_EMAIL_UNVERIFIED':
        return "Your Google account's email isn't verified yet. Verify it with Google, or sign up with a username.";
      case 'GOOGLE_ACCOUNT_CONFLICT':
        return 'This email belongs to a Marrow account linked to a different Google account.';
      case 'GOOGLE_TOKEN_EXPIRED':
      case 'GOOGLE_TOKEN_INVALID':
      case 'GOOGLE_RETRY':
        return "Google sign-in didn't go through. Try again.";
      case 'GOOGLE_UNREACHABLE':
        return "Marrow couldn't reach Google. Try again in a moment.";
      case 'ACCOUNT_DISABLED':
        return 'This Marrow account is disabled.';
      case 'OFFLINE':
        return "Marrow's server isn't reachable. Check your connection and try again.";
      default:
        return e?.message || 'Something went wrong. Try again.';
    }
  }
}
