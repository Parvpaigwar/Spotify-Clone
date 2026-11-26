import { getPlaysongData } from "./getPlaysongData";
import { playSong } from "./playSong";
import { getSongsFromLS } from "./getSongsFromLS";
import { playsInBackground } from "./libraryCopy";

// Previous = the song before the current one in the play history.
// Page hidden: a YouTube song can't start, so go back to the most recent song that plays through <audio>.
export const backwardButton = () => {
    const history = getPlaysongData();
    const current = history.length - 1;
    let previous = current < 1 ? current : current - 1;
    if (document.visibilityState === "hidden") {
        const songs = getSongsFromLS();
        while (previous >= 0 && !playsInBackground(history[previous], songs)) previous--;
        if (previous < 0) return; // nothing we can play with the screen off
    }
    playSong(history[previous]);
};
