"""What Marrow's push notifications say: several (title, body) variants per text kind, one picked at random.

Language (user decision 2026-12-27): simple **Hinglish** (Roman-script Hindi + English, the way most Indian listeners
text), short, friendly and CLEAR first, a light touch of Marrow's bones / skeleton flavour second. Friends are named
with the respectful plural ("aa gaye", "unki"), which also keeps the text gender-neutral. Never the name of a
streaming service. 5–6 variants per kind.

Placeholders: {name} {title} {song} {by} {artist} {playlist} {days} {duration} {top} {version}
({by} = " – <artist>" or ""; {top} = " Top artist: <X>." or ""; {duration} = duration_text(), e.g. "6 ghante 30 minute").

Text kinds that are not push kinds: song_playlist / song_artist / song_old_favourite / song_popular are the texts a
daily song push uses when its song came from one of the listener's playlists / their top artist / an old liked song /
what's popular on Marrow this week (push_triggers.SLOTS)."""

import random

TEXTS: dict[str, list[tuple[str, str]]] = {
    # ---------- friends ----------
    "follow": [
        ("{name} ne aapko follow kiya 👋", "Dekho wo kya sun rahe hain – Friends kholo."),
        ("Naya dost aaya 🦴", "{name} ne aapko follow kiya. Ek gaana share karo!"),
        ("{name} ab aapko follow karte hain", "Unka music dekhne ke liye Friends kholo."),
        ("Aapki crew badh gayi 👋", "{name} ne aapko follow kiya."),
        ("{name} ko aapka music pasand hai 💜", "Unhone aapko follow kiya. Aap bhi follow karo?"),
    ],
    "jam_join": [
        ("{name} aapke Jam mein aa gaye 🎧", "Saath mein suno – jo aap bajaoge, wo bhi sunenge."),
        ("Jam mein naya dost 🦴", "{name} join ho gaye. Koi achha gaana lagao!"),
        ("{name} ne aapka Jam join kiya", "Ab saath mein suno – party shuru 🎉"),
        ("Aapka Jam chal pada 🎶", "{name} aa gaye. Agla gaana aap chuno."),
        ("{name} sun rahe hain 👂", "Aapke Jam mein aa gaye. Saath mein suno!"),
    ],
    "blend_join": [
        ("{name} ne Bone Blend join kiya 💜", "\"{title}\" mein ab unki pasand bhi mix ho gayi."),
        ("\"{title}\" mein naye gaane 🎶", "{name} join ho gaye. Dono ki pasand ek saath."),
        ("{name} Blend mein aa gaye", "\"{title}\" ab aur mazedaar hai. Dekho!"),
        ("Aapka Blend badh gaya 🦴", "{name} ne \"{title}\" join kiya. Naya mix dekho."),
        ("Blend update 🎧", "{name} aa gaye – \"{title}\" mein unke gaane bhi hain ab."),
    ],
    "playlist_saved": [
        ("{name} ne aapki playlist save ki 💾", "\"{title}\" ab unki library mein hai."),
        ("Aapki playlist pasand aayi 🔥", "{name} ne \"{title}\" save kar li."),
        ("\"{title}\" ka naya fan 💜", "{name} ne ise apni library mein daala."),
        ("Waah, achhi pasand! 🎵", "{name} ne aapki playlist \"{title}\" save ki."),
        ("Aapki playlist hit hai 🦴", "{name} ne \"{title}\" save kar li. Aur banao!"),
    ],
    # ---------- daily songs (tap = plays the song) ----------
    "song_of_day": [
        ("Aaj ka gaana 🎵", "{song}{by}. Ek baar sun ke dekho!"),
        ("Song of the day 🦴", "Aaj ke liye chuna: {song}{by}. Tap karo aur suno."),
        ("Aapke liye aaj ka gaana", "{song}{by} – aapki pasand se chuna hai 🎧"),
        ("Aaj ye suno 🎶", "{song}{by}. Haddiyon tak feel hoga!"),
        ("Aaj ka special gaana ✨", "{song}{by} aapka wait kar raha hai."),
        ("Ek gaana, sirf aapke liye", "{song}{by}. Tap karke abhi suno 🎵"),
    ],
    "song_morning": [
        ("Good morning ☀️", "Subah ki shuruaat {song}{by} ke saath."),
        ("Subah ka gaana 🌅", "{song}{by}. Chai ke saath ek baar suno ☕"),
        ("Utho, haddiyon! ☀️", "Din ki shuruaat {song}{by} se karo."),
        ("Fresh subah, fresh gaana 🎵", "{song}{by} – aaram se suno."),
        ("Subah subah ek gaana? 🌤️", "{song}{by} ready hai. Tap karo."),
    ],
    "song_afternoon": [
        ("Dopahar ka break 🎧", "Thoda ruko, {song}{by} suno."),
        ("Lunch ke baad ek gaana? 🍛", "{song}{by}. Mood fresh ho jayega."),
        ("Dopahar thodi slow hai? 😴", "{song}{by} se energy wapas lao ⚡"),
        ("Kaam se 3 minute ka break", "{song}{by} – sirf aapke liye 🎵"),
        ("Dopahar ki dhun 🎶", "{song}{by}. Tap karke suno."),
    ],
    "song_evening": [
        ("Shaam ka mood 🌆", "{song}{by}. Shaam aur bhi achhi ho jayegi."),
        ("Shaam ki chai aur ye gaana ☕", "{song}{by} – tap karke suno."),
        ("Din khatam, gaana shuru 🎧", "{song}{by} se relax karo."),
        ("Shaam ho gayi 🌇", "{song}{by} aapka wait kar raha hai."),
        ("Evening vibes 🎶", "{song}{by}. Ek baar zaroor suno!"),
    ],
    "song_night": [
        ("Sone se pehle 🌙", "{song}{by}. Aaram se suno, phir so jao."),
        ("Good night 💤", "Din ka last gaana: {song}{by}."),
        ("Raat ki shanti 🌙", "{song}{by} – thoda sukoon ho jaye."),
        ("Raat ho gayi ✨", "Sone se pehle ek gaana: {song}{by}."),
        ("Raat ka gaana 🎵", "{song}{by}. Lights off, volume low 😌"),
    ],
    "song_playlist": [
        ("Aapki playlist se 🎵", "\"{playlist}\" se: {song}{by}. Phir se suno!"),
        ("\"{playlist}\" yaad hai? 📀", "Aaj usme se suno: {song}{by}."),
        ("Aapki banayi playlist 💜", "\"{playlist}\" ka ye gaana: {song}{by}."),
        ("Apni playlist se ek gaana 🎧", "{song}{by} – \"{playlist}\" se."),
        ("\"{playlist}\" bula rahi hai 🦴", "{song}{by}. Tap karke suno."),
    ],
    "song_artist": [
        ("Aapke favourite {artist} 🎤", "Suno {song} – aapke liye chuna."),
        ("{artist} ka gaana 🎶", "Aap {artist} itna sunte ho, ye bhi suno: {song}."),
        ("{artist} fans ke liye 💜", "{song}. Tap karke abhi suno!"),
        ("Aaj thoda {artist} ho jaye? 🎧", "{song} ready hai."),
        ("{artist} wapas aa gaye 🦴", "{song} – aapki pasand ka gaana."),
    ],
    "song_old_favourite": [
        ("Purana favourite 💜", "{song}{by} – kaafi din se nahi suna. Ek baar aur?"),
        ("Yaad hai ye gaana? 🎵", "{song}{by}. Aapne like kiya tha, phir se suno!"),
        ("Dhool hata ke laaye hain 🦴", "Aapka purana favourite: {song}{by}."),
        ("Bahut din ho gaye 🥺", "{song}{by} aapko miss kar raha hai."),
        ("Ek purani yaad 🎶", "{song}{by}. Tap karke suno."),
    ],
    "song_popular": [
        ("Marrow pe trending 🔥", "Is hafte sab sun rahe hain: {song}{by}."),
        ("Sab yahi sun rahe hain 🎧", "{song}{by}. Aap bhi suno!"),
        ("Is hafte ka hit 🔥", "{song}{by} – ek baar try karo."),
        ("Trending gaana 📈", "{song}{by}. Tap karke suno."),
        ("Kuch naya suno? 🎵", "Is hafte Marrow pe hit: {song}{by}."),
    ],
    # ---------- reminders / recap ----------
    "come_back": [
        ("Bahut din ho gaye 🥺", "Aapke favourite gaane wait kar rahe hain."),
        ("{days} din se koi gaana nahi 🎧", "Ek gaana ho jaye? Tap karo."),
        ("Haddiyon pe dhool jam rahi hai 🦴", "{days} din ho gaye. Chalo kuch sunte hain!"),
        ("Marrow aapko miss kar raha hai 💜", "Bas ek gaana? Aapke gaane ready hain."),
        ("Kahan ho aap? 👀", "{days} din se music band hai. Wapas aao!"),
        ("Thoda music ho jaye? 🎶", "Aapke gaane aapka wait kar rahe hain."),
    ],
    "recap": [
        ("Aapka hafta music mein 🎧", "Pichhle hafte aapne {duration} gaane sune.{top}"),
        ("Weekly recap 🦴", "Pichhle hafte {duration} music.{top} Tap karke stats dekho."),
        ("Hafte ka hisaab 📊", "Aapne {duration} gaane sune.{top}"),
        ("Waah, kya hafta tha! 🎶", "{duration} music suna.{top} Poori report dekho."),
        ("Aapki weekly report ready hai 📊", "Pichhle hafte {duration} gaane.{top}"),
    ],
    # ---------- app news / admin ----------
    "app_release": [
        ("Naya Marrow aa gaya 🦴", "Version {version} ready hai. Marrow kholo aur update karo."),
        ("Marrow {version} aa gaya ✨", "Naye features! Marrow kholo aur update karo."),
        ("Update ready hai 🔔", "Marrow {version} aa gaya. Abhi update karo."),
        ("Fresh update 🦴", "Marrow {version} – kholo aur update karo."),
        ("Marrow update 🎉", "Version {version} aa gaya. Kholo aur update karo."),
    ],
    "test": [
        ("Marrow se test 🔔", "Notifications is phone pe aa rahe hain. Tap karke Admin kholo."),
    ],
}


def pick(kind: str, rng=random, **values) -> tuple[str, str]:
    """A random (title, body) of `kind` with the placeholders filled in."""
    title, body = rng.choice(TEXTS[kind])
    return title.format(**values), body.format(**values)
