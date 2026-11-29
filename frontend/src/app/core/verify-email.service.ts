// The link in Marrow's verification email opens `/?verify=<token>`. On startup: send the token to the server,
// take it out of the address bar (history.replaceState, so a reload / bookmark doesn't send it again), refresh the
// account + playlists (the first verification brings the 3 starter playlists) and say so with a toast.
import { DOCUMENT, Injectable, inject } from '@angular/core';
import { AccountService } from './account.service';
import { ApiError } from './ytmusic';
import { LibraryActionsService } from '../browse/library-actions.service';
import { ToastService } from '../ui/toast.service';

@Injectable({ providedIn: 'root' })
export class VerifyEmailService {
  private readonly document = inject(DOCUMENT);
  private readonly account = inject(AccountService);
  private readonly actions = inject(LibraryActionsService);
  private readonly toast = inject(ToastService);

  /** Called once from App. Resolves when done (nothing to do without `?verify=`). */
  async start(): Promise<void> {
    const win = this.document.defaultView;
    if (!win) return;
    const url = new URL(win.location.href);
    const token = url.searchParams.get('verify');
    if (!token) return;
    url.searchParams.delete('verify');
    win.history.replaceState(win.history.state, '', url.pathname + url.search + url.hash);
    try {
      const { starterPlaylists } = await this.account.verifyEmail(token);
      this.actions.refreshPlaylists();
      this.toast.showToast(starterPlaylists.length ? 'emailVerified' : 'emailVerifiedAgain');
    } catch (e) {
      const err = e as ApiError;
      const why =
        err?.code === 'TOKEN_EXPIRED' ? 'It expired (links live 3 days).'
        : err?.code === 'INVALID_TOKEN' ? 'It is not valid any more.'
        : 'The server did not answer.';
      this.toast.showToast('verifyFailed', why);
    }
  }
}
