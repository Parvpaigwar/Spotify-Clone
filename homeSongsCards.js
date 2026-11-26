import { FALLBACK_IMAGE, imageUrl } from "./media";
import { clearQueue, isInUpNext, onUpNextChange, playNext, removeFromUpNext } from "./playQueue";
import { playSong } from "./playSong";
import { saveSong } from "./saveData";
import { showToast } from "./showToast";
import { knownBackgroundVersion, onBackgroundVersionFound, prefetchAudiusVersion } from "./audius";

const songTemplate = document.querySelector("#songTemplate");

function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]]; // Swap elements
    }
}

// Play next button look: queued = accent icon, always visible, "Remove from Play next"
const setNextButtonState = (button, name, queued) => {
    button.classList.toggle("is-queued", queued);
    button.setAttribute("aria-pressed", String(queued));
    button.title = queued ? "Remove from Play next" : "Play next";
    button.setAttribute("aria-label", queued ? `Remove ${name} from Play next` : `Play ${name} next`);
};

// Keep every card in sync (the same song can be in several rows / search results)
onUpNextChange((ids) => {
    document.querySelectorAll(".App__section-grid-item[data-song-id]").forEach((card) => {
        const button = card.querySelector(".cardNext");
        if (!button) return;
        const queued = ids.includes(card.dataset.songId);
        if (button.classList.contains("is-queued") !== queued) {
            setNextButtonState(button, card.querySelector(".songName")?.textContent ?? "this song", queued);
        }
    });
});

// "Plays with screen off" badge (top-left of the cover)
const addMoon = (card) => {
    if (card.querySelector(".cardBackground")) return;
    const moon = document.createElement("span");
    moon.className = "cardBackground";
    moon.title = "Plays with screen off";
    moon.setAttribute("aria-label", "Plays with screen off");
    moon.innerHTML = '<i class="fa-solid fa-moon" aria-hidden="true"></i>';
    card.querySelector(".featured-image").append(moon);
};
onBackgroundVersionFound((id) =>
    document.querySelectorAll(`.App__section-grid-item[data-song-id="${CSS.escape(id)}"]`).forEach(addMoon)
);

// Build one song card from the template. Clicking it saves + plays the song.
// `song` is { id, name, singer, image, song, badge?, youtubeQuery? }.
export const createSongCard = (song) => {
    const fragment = document.importNode(songTemplate.content, true);
    const card = fragment.querySelector(".App__section-grid-item");
    card.dataset.songId = String(song.id);
    card.querySelector(".songName").textContent = song.name;
    card.querySelector(".songSinger").textContent = song.singer;
    const img = card.querySelector(".songImage");
    img.src = imageUrl(song.image);
    img.alt = song.name;
    img.loading = "lazy";
    // Broken cover link (happens with some search results): show a placeholder instead
    img.addEventListener("error", () => { img.src = FALLBACK_IMAGE; }, { once: true });

    if (song.badge) {
        const badge = document.createElement("span");
        badge.className = "songBadge";
        badge.textContent = song.badge;
        card.append(badge);
    }

    // iTunes songs: small moon on the cover once we know the song can play with the screen off
    // (looked up in idle time, throttled, cached: audius.js; found later → onBackgroundVersionFound below)
    if (String(song.id).startsWith("itunes:")) {
        if (knownBackgroundVersion(song.id)) addMoon(card);
        else prefetchAudiusVersion(song, { stillWanted: () => card.isConnected });
    }

    // "Play next": the round button on the cover, or right-click on the card. Again = take it out.
    const toggleNext = (event) => {
        event.preventDefault();
        event.stopPropagation(); // don't play the card now
        if (isInUpNext(song.id)) {
            removeFromUpNext(song.id);
            showToast("removedFromNext", song.name);
            return;
        }
        saveSong(song); // so playSong can find it later
        playNext(song.id);
        showToast("playNext", song.name);
    };
    const nextButton = document.createElement("button");
    nextButton.type = "button";
    nextButton.className = "cardNext";
    nextButton.innerHTML = '<i class="fa-solid fa-list" aria-hidden="true"></i>';
    nextButton.addEventListener("click", toggleNext);
    card.querySelector(".featured-image").append(nextButton);
    card.addEventListener("contextmenu", toggleNext);
    setNextButtonState(nextButton, song.name, isInUpNext(song.id));

    card.addEventListener("click", () => {
        clearQueue(); // picking a song by hand ends any playlist queue
        saveSong(song);
        playSong(song.id);
    });
    return card;
};

// Shuffle a list and render it into a container. `mood`: the row's vibe (see moods.js)
const renderSongs = (songs, containerSelector, mood) => {
    const songContainer = document.querySelector(containerSelector);
    shuffleArray(songs);
    songs.forEach((rowSong) => {
        const song = { ...rowSong, mood };
        songContainer.append(createSongCard(song));
        saveSong(song); // so liked songs / startup song work before any click
    });
};

export const homeSongsCards = (songs, songs2, songs3, songs4, songs5) => {
    if (!songs) {
        return false;
    }
    renderSongs(songs, "#songContainer", "drive");
    renderSongs(songs2, "#songContainersecond", "party");
    renderSongs(songs3, "#songContainerThird", "moonlit");
    renderSongs(songs4, "#songContainerFourth", "rain");
    renderSongs(songs5, "#songContainerFivth", "drive");
};
