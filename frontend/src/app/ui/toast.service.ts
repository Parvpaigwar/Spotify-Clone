import { DOCUMENT, Injectable, NgZone, inject } from '@angular/core';
import { MODE_SWITCH } from '../core/mode';

// Port of showToast.js.
// Pop-up messages, in the skeleton voice. Each kind has a few pictures and lines; one is picked at random
// (never the same line twice in a row). {name} is replaced by the song name.
// The toast is built with plain DOM and appended to <body> (CSS: `body > .toast`, look + motion in src/toast.css).
// 2026-12-02 redesign: a compact glass pill (small round skeleton icon, one-line title, short line) at the bottom
// centre above the player bar (phone Now Playing page open: above the bottom safe area). It slides/fades in, fades
// out BEFORE it is removed, a new toast crossfades over the old one (the newest is always the first `body > .toast`),
// tap or swipe down dismisses it, an action is a small text button inside the pill. Runs outside Angular's zone
// (timers, pointer listeners); only the action callback re-enters it.
const pin = (n: string) => `/theme/pins/${n}.webp`;
const theme = (n: string) => `/theme/${n}.png`;

const KINDS: Record<string, { art: string[]; lines: string[][] }> = {
    comingSoon: {
        art: [pin("candle-turntable"), pin("hoodie-coffee"), theme("walkman"), pin("coffee-headphones")],
        lines: [
            ["Still digging this one up", "Give the skeleton a few more nights with the shovel."],
            ["Not risen yet", "This feature is still six feet under. Soon."],
            ["Bones under construction", "We're still putting this one together, rib by rib."],
            ["The coffin's still closed", "Knock again later. Something is stirring in there."],
            ["Buried for now", "It comes out at midnight. Just not this midnight."],
        ],
    },
    add: {
        art: [pin("red-headphones"), theme("pinkskull")],
        lines: [
            ["Saved to your bones", "{name} is now in Liked Songs."],
            ["Straight to the heart you don't have", "{name} added to Liked Songs."],
            ["The skeleton approves", "{name} is in Liked Songs."],
        ],
    },
    repeat: {
        art: [pin("sunglasses-headphones")],
        lines: [
            ["Already in the crypt", "{name} is in Liked Songs already."],
            ["Loved it once, love it still", "{name} was already liked."],
        ],
    },
    unliked: {
        art: [pin("headache-headphones"), theme("walkman")],
        lines: [
            ["Back to the dust", "{name} left Liked Songs."],
            ["Unloved, unburied", "{name} is out of Liked Songs."],
        ],
    },
    playNext: {
        art: [pin("vinyl-hands"), pin("dancing-earbuds"), pin("orange-headphones")],
        lines: [
            ["Next in line from the grave", "{name} plays next."],
            ["Queued up, bones and all", "{name} rattles on right after this one."],
            ["Dug up for later", "{name} is up next."],
        ],
    },
    removedFromNext: {
        art: [pin("vinyl-hands"), pin("headache-headphones"), theme("walkman")],
        lines: [
            ["Back in the grave", "{name} won't play next."],
            ["Reburied", "{name} is out of the Play next line."],
            ["Changed our bones about it", "{name} left the queue."],
        ],
    },
    likedsongplaylist: {
        art: [pin("dancing-earbuds"), theme("boombox")],
        lines: [
            ["Raising your favourites", "Playing Liked Songs."],
            ["The bones remember", "Playing everything you liked."],
        ],
    },
    noLikedSongs: {
        art: [pin("headache-headphones"), theme("walkman")],
        lines: [
            ["An empty grave", "No liked songs yet. Tap the heart on a song you love."],
            ["The skeleton is lonely", "Like a song and it will wait for you here."],
        ],
    },
    noSongPlaying: {
        art: [pin("real-headphones")],
        lines: [
            ["Dead silence", "Nothing is playing. Pick a song first."],
            ["Not a rattle", "Play something, then try again."],
        ],
    },
    youtubeFallback: {
        art: [pin("headache-headphones"), pin("hooded-headphones")],
        lines: [
            ["The full song stayed buried", "The full song didn't answer, so here's a 30-second preview."],
            ["Only a bone of it", "Couldn't get the full song. Playing a 30-second preview."],
        ],
    },
    playlistAdd: {
        art: [pin("vinyl-hands"), theme("boombox")],
        lines: [
            ["Buried in {name}", "Saved to the playlist. It'll keep."],
            ["Into the crypt", "Added to {name}."],
        ],
    },
    playlistNew: {
        art: [pin("vinyl-hands"), theme("pinkskull")],
        lines: [
            ["A fresh grave", "{name} is ready. Fill it with bones."],
            ["Dug and ready", "{name} is waiting for its first song."],
        ],
    },
    serverDown: {
        art: [pin("headache-headphones"), pin("hooded-headphones")],
        lines: [
            ["The crypt is locked", "Marrow's server isn't answering. Try again in a moment."],
        ],
    },
    lightMode: {
        art: [pin("hooded-headphones"), pin("moon-guitar"), theme("skeleton")],
        lines: [
            ["Skeletons only come out at night", "Light mode would turn us to dust. It stays off, forever."],
            ["Nice try, sunshine", "We burn in daylight. Dark mode is the only mode."],
            ["The sun is not welcome here", "Light mode is permanently disabled, for our safety."],
            ["Hiss!", "Put that light away. The dead are trying to listen to music."],
        ],
    },
    resume: {
        art: [pin("vinyl-skull"), pin("hooded-headphones"), theme("skeleton")],
        lines: [
            ["Rose from the grave", "Tap to pick up {name} at {time}."],
            ["The bones are back", "{name} waited for you. Tap to go on from {time}."],
            ["Back from the dead", "Tap to keep playing {name} from {time}."],
        ],
    },
    emailVerified: {
        art: [theme("pinkskull"), theme("walkman"), theme("boombox")],
        lines: [
            ["Bones dug up", "Email verified. Welcome to the crypt."],
            ["Risen from the grave", "Email verified. Your bones are yours for good."],
            ["The crypt knows your name", "Email verified."],
        ],
    },
    // the gate closed (code / admin verified, password set): 2026-12-03
    welcome: {
        art: [theme("pinkskull"), theme("boombox"), theme("walkman")],
        lines: [["Welcome to Marrow", "You're in. Dig up something good."], ["Welcome to Marrow", "Your bones are ready to rattle."]],
    },
    emailVerifiedAgain: {
        art: [pin("sunglasses-headphones"), theme("skeleton")],
        lines: [
            ["Signed in blood (well, bone)", "Email verified."],
            ["Confirmed by the crypt", "Your email is verified."],
        ],
    },
    verifyFailed: {
        art: [pin("headache-headphones"), pin("hooded-headphones")],
        lines: [
            ["That link crumbled to dust", "{name} Send a new one from your Profile."],
            ["The grave stayed shut", "{name} Ask for a fresh link on your Profile."],
        ],
    },
    verifySent: {
        art: [pin("candle-turntable"), theme("walkman")],
        lines: [
            ["A letter from the crypt", "Check {name} for your 6-digit code (and the spam folder)."],
            ["Raven dispatched", "A fresh code is on its way to {name}."],
        ],
    },
    // Edit profile (browse/edit-profile.component.ts)
    profileSaved: {
        art: [pin("sunglasses-headphones"), theme("skeleton")],
        lines: [["New name carved", "Your profile is saved."], ["Headstone updated", "Your profile is saved."]],
    },
    passwordChanged: {
        art: [pin("hooded-headphones"), theme("skeleton")],
        lines: [["New lock on the crypt", "Password saved. Other devices were logged out."]],
    },
    // share links + Bone Blend (browse/share, browse/blend)
    linkCopied: {
        art: [pin("vinyl-hands"), pin("dancing-earbuds")],
        lines: [
            ["Link copied", "Paste it anywhere: {name} is ready to dig up."],
            ["Link copied", "Send it to a fellow skeleton."],
        ],
    },
    logCopied: {
        art: [pin("vinyl-hands")],
        lines: [["Log copied", "Paste it in a message to the people who build Marrow."]],
    },
    linkCopiedInsta: {
        art: [pin("vinyl-hands"), pin("dancing-earbuds")],
        lines: [["Link copied", "Paste it in Instagram: a chat or your story."]],
    },
    linkCopyFailed: {
        art: [pin("headache-headphones")],
        lines: [["Couldn't copy the link", "Copy it by hand: {name}"]],
    },
    // Offline downloads (playback/downloads/)
    dlQueued: {
        art: [pin("vinyl-hands"), theme("walkman")],
        lines: [
            ["Digging it up", "{name} is downloading to this phone."],
            ["Into the crypt it goes", "{name} is on its way for offline."],
        ],
    },
    dlManyQueued: {
        art: [pin("vinyl-hands"), theme("boombox")],
        lines: [["Shovels out", "{name} are downloading, 2 at a time."]],
    },
    dlWaiting: {
        art: [pin("hoodie-coffee"), pin("candle-turntable")],
        lines: [["Queued for later", "Downloads start when you're back on Wi-Fi or online."]],
    },
    dlDone: {
        art: [pin("dancing-earbuds"), pin("red-headphones")],
        lines: [
            ["Buried safe on your phone", "{name} plays without internet now."],
            ["Yours, offline", "{name} is downloaded."],
        ],
    },
    dlManyDone: {
        art: [pin("dancing"), pin("dancing-earbuds")],
        lines: [["All dug up", "{name} play without internet now."]],
    },
    dlAllDone: {
        art: [pin("sunglasses-headphones")],
        lines: [["Already in the crypt", "These songs are downloaded or on their way."]],
    },
    dlRemoved: {
        art: [pin("headache-headphones"), theme("walkman")],
        lines: [["Back to the dust", "{name} is off this phone."]],
    },
    dlRemovedAll: {
        art: [pin("headache-headphones")],
        lines: [["Crypt swept clean", "Every download is off this phone."]],
    },
    dlFailed: {
        art: [pin("headache-headphones")],
        lines: [["That one wouldn't come up", "{name} couldn't download. Try again in a bit."]],
    },
    dlCant: {
        art: [pin("headache-headphones")],
        lines: [["Can't take this one with you", "Only full songs from the catalog can be downloaded."]],
    },
    dlFolder: {
        art: [pin("vinyl-skull"), theme("walkman")],
        lines: [["New downloads go here", "Songs you download are saved in {name}."]],
    },
    dlFound: {
        art: [pin("dancing-earbuds"), pin("sunglasses-headphones")],
        lines: [["Dug back up", "Found {name} you downloaded before. They play offline again."]],
    },
    dlFolderFail: {
        art: [pin("headache-headphones")],
        lines: [["That folder won't open", "Marrow couldn't save songs there. Try another folder."]],
    },
    dlFull: {
        art: [pin("headache-headphones")],
        lines: [["The crypt is full", "No space left on this phone. Remove some downloads first."]],
    },
    // "On this phone" (browse/local-music/): a file picked in an earlier visit (website) or gone from the phone
    localGone: {
        art: [pin("headache-headphones")],
        lines: [["That file wandered off", "{name} isn't on this device any more. Open On this phone and pick it again."]],
    },
    sharedSaved: {
        art: [pin("red-headphones"), pin("vinyl-skull")],
        lines: [["Saved to your library", "{name} is one of your playlists now."]],
    },
    blendJoined: {
        art: [pin("dancing"), pin("dancing-earbuds")],
        lines: [
            ["You're in the Blend", "{name} now mixes your bones with theirs."],
            ["Bones blended", "Welcome to {name}."],
        ],
    },
    blendFull: {
        art: [pin("headache-headphones")],
        lines: [["This Blend is full", "Ten skeletons is the limit. Start a Blend of your own."]],
    },
    blendLogin: {
        art: [pin("hooded-headphones")],
        lines: [["Log in first", "Blends and saved playlists need a Marrow account."]],
    },
    blendLeft: {
        art: [pin("moon-guitar")],
        lines: [["You left the Blend", "{name} keeps rattling without you."]],
    },
    // Collaborative playlists (browse/collab/) + friend profiles (browse/friends/)
    collabAdded: {
        art: [pin("dancing"), pin("dancing-earbuds")],
        lines: [["Playlist shared", "{name} can add, remove and reorder songs now."]],
    },
    collabMade: {
        art: [pin("dancing"), pin("dancing-earbuds")],
        lines: [["Made together", "{name} is in both your libraries. Dig in."]],
    },
    collabLeft: {
        art: [pin("moon-guitar")],
        lines: [["You left the playlist", "{name} is gone from your library. The others keep it."]],
    },
    collabNotMutual: {
        art: [pin("hooded-headphones")],
        lines: [["Follow each other first", "Playlists together are for friends who follow each other."]],
    },
    collabGone: {
        art: [pin("headache-headphones")],
        lines: [["That playlist is gone", "Its owner deleted it or took you off it."]],
    },
    // Jam: listen together (jam/jam.service.ts)
    jamStarted: {
        art: [pin("dancing"), pin("dancing-earbuds")],
        lines: [["Jam started", "Invite your friends: everyone hears the same second."]],
    },
    jamJoined: {
        art: [pin("dancing"), pin("dancing-earbuds")],
        lines: [["You're in the Jam", "Listening along with {name}."]],
    },
    jamFull: {
        art: [pin("headache-headphones")],
        lines: [["This Jam is full", "Ten skeletons is the limit. Start a Jam of your own."]],
    },
    jamLogin: {
        art: [pin("hooded-headphones")],
        lines: [["Log in first", "Jams need a Marrow account."]],
    },
    jamLeft: {
        art: [pin("moon-guitar")],
        lines: [["You left the Jam", "Your music is yours again."]],
    },
    jamEndedByMe: {
        art: [pin("moon-guitar")],
        lines: [["Jam ended", "Everyone's music is their own again."]],
    },
    jamEnded: {
        art: [pin("moon-guitar")],
        lines: [["The Jam ended", "The host closed it. Your music is yours again."]],
    },
    jamRemoved: {
        art: [pin("moon-guitar")],
        lines: [["You're out of the Jam", "Join again with the invite link."]],
    },
    jamNotAllowed: {
        art: [pin("hooded-headphones")],
        lines: [["{name} picks the songs", "You can play, pause and seek. Ask the host to let everyone pick songs."]],
    },
    jamQueued: {
        art: [pin("vinyl-hands"), pin("red-headphones")],
        lines: [["Added to the Jam", "{name} plays for everyone after the songs before it."]],
    },
    storySaved: {
        art: [pin("vinyl-painting")],
        lines: [["Story saved", "The picture is in your downloads."]],
    },
    reportSent: {
        art: [pin("vinyl-skull"), pin("hooded-headphones")],
        lines: [
            ["Thanks, report sent", "The crypt keeper will read it. Replies show up under My reports."],
            ["Sent to the crypt", "We'll dig into it. Check My reports for an answer."],
        ],
    },
    iconSet: {
        art: [pin("vinyl-skull"), theme("pinkskull")],
        lines: [["New icon set", "Marrow wears its new face on your home screen."]],
    },
    adminSaved: {
        art: [pin("vinyl-skull")],
        lines: [["Saved", "{name}"]],
    },
    // Sleep timer (playback/sleep-timer): the music was paused / the timer was set
    sleep: {
        art: [pin("moon-guitar"), pin("hooded-headphones")],
        lines: [
            ["Sleep tight", "The bones stopped the music. Play picks it up where it left off."],
            ["Lights out", "The skeleton turned the music down for the night."],
            ["Rest those bones", "Music paused. Sweet dreams."],
        ],
    },
    sleepSet: {
        art: [pin("moon-guitar")],
        lines: [
            ["Sleep timer on", "{name}"],
        ],
    },
    error: {
        art: [pin("headache-headphones"), pin("vinyl-skull")],
        lines: [
            ["Something snapped", "A bone came loose. Try that again."],
            ["The crypt didn't answer", "Check your connection and try again."],
        ],
    },
    // push notifications that arrive while Marrow is open (core/push.service.ts): title + text come with them
    push: {
        art: [pin("red-headphones"), pin("vinyl-hands"), pin("dancing-earbuds")],
        lines: [["Something new", "Tap to see it."]],
    },
};

export interface ToastOptions {
  time?: string;
  /** a message of its own instead of the kind's random lines (push notifications shown in the app) */
  title?: string;
  text?: string;
  /** makes the message actionable: a small text button inside the pill (the toast stays up longer) */
  onClick?: () => void;
  /** the action button's label (default "Open") */
  action?: string;
}

const SHOW_MS = 3600;
const ACTION_SHOW_MS = 12000;
const EXIT_MS = 180; // keep in step with src/toast.css (.is-leaving)
const SWIPE_PX = 26;

@Injectable({ providedIn: 'root' })
export class ToastService {
  private readonly document = inject(DOCUMENT);
  private readonly zone = inject(NgZone);
  private readonly last: Record<string, number> = {};
  private current: HTMLElement | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // dev builds: preview from the console / CDP (test/toast.mjs): __marrowToast('playlistAdd', 'Bone Lounge')
    if (MODE_SWITCH) (this.document.defaultView as any).__marrowToast = (kind: string, name?: string, opts?: ToastOptions) => this.showToast(kind, name, opts);
  }

  private pick<T>(kind: string, list: T[], key: string): T {
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === this.last[kind + key]) i = (i + 1) % list.length;
    this.last[kind + key] = i;
    return list[i];
  }

  // options (optional): { time } fills {time}; { onClick, action } adds a small action button (stays up longer)
  showToast(operation: string, name = '', options: ToastOptions = {}): void {
    this.zone.runOutsideAngular(() => this.show(operation, name, options));
  }

  /** Fade the visible toast out (if any). */
  dismiss(): void {
    if (this.current) this.leave(this.current);
  }

  private show(operation: string, name: string, { time = '', onClick, action, title: ownTitle, text: ownText }: ToastOptions): void {
    const document = this.document;
    const kind = KINDS[operation] ? operation : 'repeat';
    const { art, lines } = KINDS[kind];
    const [title, text] = ownTitle ? [ownTitle, ownText || ''] : this.pick(kind, lines, 'line');
    const fill = (s: string) => s.replace('{name}', name || 'This song').replace('{time}', time);

    const toast = document.createElement('div');
    toast.className = 'toast is-before';
    toast.dataset['kind'] = kind;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('aria-atomic', 'true');
    const icon = document.createElement('div');
    icon.className = 'toast__icon';
    const img = document.createElement('img');
    img.src = this.pick(kind, art, 'art');
    img.alt = '';
    img.decoding = 'async';
    icon.append(img);
    const copy = document.createElement('div');
    copy.className = 'toast__copy';
    const strong = document.createElement('strong');
    strong.textContent = fill(title);
    const span = document.createElement('span');
    span.textContent = fill(text);
    copy.append(strong, span);
    toast.append(icon, copy);

    let button: HTMLButtonElement | null = null;
    if (onClick) {
      toast.classList.add('is-action');
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'toast__action';
      button.textContent = action || 'Open';
      toast.append(button);
    }

    // newest first, so `body > .toast` always finds the message on screen; the old one crossfades away under it
    const body = document.body;
    body.insertBefore(toast, body.querySelector(':scope > .toast'));
    body.querySelectorAll<HTMLElement>(':scope > .toast').forEach((t) => t !== toast && this.leave(t));
    void toast.getBoundingClientRect(); // commit the start state (works in hidden tabs too, unlike rAF)
    toast.classList.remove('is-before');
    this.current = toast;

    // auto-hide; paused while a mouse is over it or it has keyboard focus
    let remaining = onClick ? ACTION_SHOW_MS : SHOW_MS;
    let startedAt = 0;
    const run = () => {
      clearTimeout(this.hideTimer);
      startedAt = performance.now();
      this.hideTimer = setTimeout(() => this.leave(toast), remaining);
    };
    const pause = () => {
      if (this.current !== toast) return;
      clearTimeout(this.hideTimer);
      remaining = Math.max(1500, remaining - (performance.now() - startedAt));
    };
    run();
    toast.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && pause());
    toast.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && this.current === toast && run());
    toast.addEventListener('focusin', pause);
    toast.addEventListener('focusout', () => this.current === toast && run());
    toast.addEventListener('keydown', (e) => e.key === 'Escape' && this.leave(toast));

    // tap = dismiss (the action button = its action), swipe down = dismiss, a short drag snaps back
    let startY = 0;
    let dy = 0;
    let dragging = false;
    let moved = false;
    toast.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      moved = false;
      startY = e.clientY;
      dy = 0;
    });
    toast.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      dy = Math.max(0, e.clientY - startY);
      if (!moved && Math.abs(e.clientY - startY) < 6) return;
      if (!moved) {
        moved = true;
        try { toast.setPointerCapture(e.pointerId); } catch { /* already gone */ }
        toast.classList.add('is-dragging');
      }
      toast.style.transform = `translateY(${dy}px)`;
      toast.style.opacity = String(Math.max(0.25, 1 - dy / 90));
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      if (!moved) return;
      toast.classList.remove('is-dragging');
      if (dy > SWIPE_PX) {
        toast.style.transform = `translateY(${dy + 24}px)`;
        toast.style.opacity = '0';
        this.leave(toast);
      } else {
        toast.style.transform = '';
        toast.style.opacity = '';
      }
    };
    toast.addEventListener('pointerup', end);
    toast.addEventListener('pointercancel', end);
    toast.addEventListener('click', (e) => {
      if (moved) return;
      this.leave(toast);
      if (button && onClick && (e.target as Node) && button.contains(e.target as Node)) this.zone.run(onClick);
    });
  }

  /** Fade + slide out, then remove (never vanishes abruptly). */
  private leave(toast: HTMLElement): void {
    if (toast.classList.contains('is-leaving')) return;
    if (this.current === toast) {
      this.current = null;
      clearTimeout(this.hideTimer);
    }
    toast.classList.remove('is-before', 'is-dragging');
    toast.classList.add('is-leaving');
    toast.setAttribute('aria-hidden', 'true');
    toast.removeAttribute('aria-live');
    let gone = false;
    const done = () => {
      if (gone) return;
      gone = true;
      toast.remove();
    };
    toast.addEventListener('transitionend', (e) => e.target === toast && e.propertyName === 'opacity' && done());
    setTimeout(done, EXIT_MS + 120);
  }
}
