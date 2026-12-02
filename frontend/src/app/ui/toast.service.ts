import { DOCUMENT, Injectable, inject } from '@angular/core';

// Port of showToast.js.
// Pop-up messages, in the skeleton voice. Each kind has a few pictures and lines; one is picked at random
// (never the same line twice in a row). {name} is replaced by the song name.
// The toast is built with plain DOM and appended to <body> (CSS: `body > .toast`), exactly as before.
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
    linkCopyFailed: {
        art: [pin("headache-headphones")],
        lines: [["Couldn't copy the link", "Copy it by hand: {name}"]],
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
        lines: [["{name} is at the controls", "Ask the host to let everyone control the Jam."]],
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
    adminSaved: {
        art: [pin("vinyl-skull")],
        lines: [["Saved", "{name}"]],
    },
    error: {
        art: [pin("headache-headphones"), pin("vinyl-skull")],
        lines: [
            ["Something snapped", "A bone came loose. Try that again."],
            ["The crypt didn't answer", "Check your connection and try again."],
        ],
    },
};

export interface ToastOptions {
  time?: string;
  onClick?: () => void;
}

@Injectable({ providedIn: 'root' })
export class ToastService {
  private readonly document = inject(DOCUMENT);
  private readonly last: Record<string, number> = {};

  private pick<T>(kind: string, list: T[], key: string): T {
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === this.last[kind + key]) i = (i + 1) % list.length;
    this.last[kind + key] = i;
    return list[i];
  }

  // options (optional): { time } fills {time}; { onClick } makes the whole message a button (stays up longer)
  showToast(operation: string, name = '', { time = '', onClick }: ToastOptions = {}): void {
    const document = this.document;
    const kind = KINDS[operation] ? operation : 'repeat';
    const { art, lines } = KINDS[kind];
    const [title, text] = this.pick(kind, lines, 'line');

    document.querySelector('.toast')?.remove(); // one message at a time

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    const img = document.createElement('img');
    img.src = this.pick(kind, art, 'art');
    img.alt = '';
    const copy = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = title.replace('{name}', name || 'This song').replace('{time}', time);
    const span = document.createElement('span');
    span.textContent = text.replace('{name}', name || 'This song').replace('{time}', time);
    copy.append(strong, span);
    toast.append(img, copy);
    if (onClick) {
      toast.classList.add('is-action');
      toast.setAttribute('role', 'button');
      toast.tabIndex = 0;
      toast.style.cursor = 'pointer';
      const act = () => {
        toast.remove();
        onClick();
      };
      toast.addEventListener('click', act);
      toast.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), act()));
    }
    document.body.appendChild(toast);

    setTimeout(() => toast.remove(), onClick ? 12000 : 3600);
  }
}
