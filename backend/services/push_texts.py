"""What Marrow's push notifications say: many (title, body) variants per text kind.

Language (user decisions 2026-12-27): simple **Hinglish** (Roman-script Hindi + English, the way most Indian listeners
text), short and CLEAR first, with a proper Marrow flavour: haddi / haddiyan, skeleton, khopdi, kabristan, crypt,
dhool, rattle 🦴💀. Friends are named with the respectful plural ("aa gaye", "unki"), which also keeps the text
gender-neutral. Never the name of a streaming service.

Day-by-day uniqueness (`pick_for`): ≥ 14 variants per daily-song kind, ≥ 8 for the others. Each listener walks through
a kind's variants in their own shuffled order (seeded by user id + kind), one step per local day for the daily songs
(per week for the recap, per push for event kinds), so nobody sees the same variant of a kind again within its cycle
(any 14 days in a row for the daily songs). Every title template is unique across all kinds, and `avoid` (titles already sent today) steps past a clash, so
a listener never gets the same title twice in one day.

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
        ("Crypt mein naya dost 🦴", "{name} ne aapko follow kiya. Ek gaana share karo!"),
        ("{name} ab aapko follow karte hain", "Unka music dekhne ke liye Friends kholo."),
        ("Aapki skeleton crew badh gayi 💀", "{name} ne aapko follow kiya."),
        ("{name} ko aapka music pasand hai 💜", "Unhone aapko follow kiya. Aap bhi follow karo?"),
        ("Naya follower aaya 🎉", "{name} aapke gaane dekhna chahte hain."),
        ("{name} aapki haddiyon ke fan 🦴", "Unhone aapko follow kiya. Hi bolo!"),
        ("Ek aur skeleton jud gaya 👋", "{name} ab aapko follow karte hain."),
    ],
    "jam_join": [
        ("{name} aapke Jam mein aa gaye 🎧", "Saath mein suno – jo aap bajaoge, wo bhi sunenge."),
        ("Jam mein naya skeleton 🦴", "{name} join ho gaye. Koi achha gaana lagao!"),
        ("{name} ne aapka Jam join kiya", "Ab saath mein suno – party shuru 🎉"),
        ("Aapka Jam chal pada 🎶", "{name} aa gaye. Agla gaana aap chuno."),
        ("{name} sun rahe hain 👂", "Aapke Jam mein aa gaye. Saath mein suno!"),
        ("Crypt party shuru 💀🎉", "{name} aapke Jam mein hain."),
        ("Do skeleton, ek gaana 🦴🦴", "{name} ne Jam join kiya. Volume up!"),
        ("{name} Jam mein aa pahunche 🎧", "Haddiyan saath mein hilao!"),
    ],
    "blend_join": [
        ("{name} ne Bone Blend join kiya 💜", "\"{title}\" mein ab unki pasand bhi mix ho gayi."),
        ("\"{title}\" mein naye gaane 🎶", "{name} join ho gaye. Dono ki pasand ek saath."),
        ("{name} Blend mein aa gaye", "\"{title}\" ab aur mazedaar hai. Dekho!"),
        ("Aapka Blend badh gaya 🦴", "{name} ne \"{title}\" join kiya. Naya mix dekho."),
        ("Blend update 🎧", "{name} aa gaye – \"{title}\" mein unke gaane bhi hain ab."),
        ("Bone Blend mein naya taste 🦴", "{name} join ho gaye. \"{title}\" check karo."),
        ("{name} ki haddiyan bhi blend hui 💀", "\"{title}\" ab dono ki pasand se bana hai."),
        ("\"{title}\" ab aur rangeen 💜", "{name} join ho gaye. Naya mix suno!"),
    ],
    "playlist_saved": [
        ("{name} ne aapki playlist save ki 💾", "\"{title}\" ab unki library mein hai."),
        ("Aapki playlist pasand aayi 🔥", "{name} ne \"{title}\" save kar li."),
        ("\"{title}\" ka naya fan 💜", "{name} ne ise apni library mein daala."),
        ("Waah, achhi pasand! 🎵", "{name} ne aapki playlist \"{title}\" save ki."),
        ("Aapki playlist hit hai 🦴", "{name} ne \"{title}\" save kar li. Aur banao!"),
        ("{name} ko aapki playlist bha gayi 🎶", "\"{title}\" unhone save kar li."),
        ("Crypt mein aapki playlist ka jalwa 💀", "{name} ne \"{title}\" save ki."),
        ("\"{title}\" ab {name} ke paas bhi 🦴", "Aapki pasand share ho rahi hai!"),
    ],
    # ---------- daily songs (tap = plays the song), ≥ 14 each = two weeks without a repeat ----------
    "song_of_day": [
        ("Aaj ka gaana 🦴", "{song}{by}. Ek baar sun ke dekho!"),
        ("Aaj ki khopdi-hila dene wali dhun 💀", "{song}{by}. Tap karo aur suno."),
        ("Song of the day 🎵", "Crypt se chun ke laaye: {song}{by}."),
        ("Aaj haddiyon ka gaana ye hai 🦴", "{song}{by} – aapki pasand se chuna."),
        ("Marrow ka aaj ka pick 💀", "{song}{by}. Haddiyon tak feel hoga!"),
        ("Kabristan se aaj ka hit 🪦", "{song}{by} aapka wait kar raha hai."),
        ("Aaj ka special 🦴✨", "{song}{by} – sirf aapke liye."),
        ("Dhool jhaad ke laaye hain 🦴", "Aaj suno: {song}{by}."),
        ("Haddiyan bajne wali hain 🎶", "Aaj ka gaana: {song}{by}."),
        ("Aaj ki dhun, aapke naam 💜", "{song}{by}. Tap karke abhi suno."),
        ("Ek gaana, sirf aapke liye 🎧", "{song}{by} – khopdi mein bas jayega 💀"),
        ("Aaj ye rattle karega 🦴", "{song}{by}. Ek baar zaroor suno!"),
        ("Crypt ka daily gaana 🎵", "Aaj: {song}{by}."),
        ("Aaj ka gaana ready hai 💀🎧", "{song}{by} – kab se nahi suna!"),
    ],
    "song_morning": [
        ("Haddiyon mein josh bhar do ☀️", "Subah ka gaana: {song}{by}."),
        ("Good morning, skeleton ☀️", "Subah ki shuruaat {song}{by} ke saath."),
        ("Khopdi jaag gayi? 💀☀️", "Chai ke saath suno: {song}{by} ☕"),
        ("Utho, haddiyon! 🦴", "Din ki shuruaat {song}{by} se karo."),
        ("Subah ki pehli dhun 🌅", "{song}{by} – aaram se haddiyan jagao."),
        ("Kabristan mein subah ho gayi 🌄", "Ek shaant gaana: {song}{by}."),
        ("Neend ki dhool jhaado ☀️", "{song}{by} se din shuru karo."),
        ("Subah subah ek gaana? 🌤️", "{song}{by} ready hai. Tap karo 🦴"),
        ("Haddiyan stretch karo 🧘", "Aur suno {song}{by}."),
        ("Morning rattle 🦴☀️", "Halki si dhun: {song}{by}."),
        ("Fresh subah, fresh haddiyan 🌞", "{song}{by} – sukoon se suno."),
        ("Alarm ke baad ye suno ⏰", "{song}{by}. Haddiyon ko pyaar se jagao."),
        ("Subah ki chai, Marrow ki dhun ☕", "{song}{by} – tap karke suno."),
        ("Aankhein kholo, khopdi! 👀", "Subah ka gaana: {song}{by} 🎵"),
    ],
    "song_afternoon": [
        ("Dopahar ka bone-break 🎧", "Thoda ruko, {song}{by} suno."),
        ("Lunch ke baad haddiyan hilao 🍛", "{song}{by}. Mood fresh ho jayega."),
        ("Dopahar mein khopdi slow? 😴", "{song}{by} se energy wapas lao ⚡"),
        ("Kaam se 3 minute ka break 🦴", "{song}{by} – sirf aapke liye."),
        ("Dopahar ki dhun 🎶", "{song}{by}. Haddiyon ko thoda aaram."),
        ("Neend aa rahi hai? 🥱", "{song}{by} se haddiyan jagao!"),
        ("Garmi mein thandi dhun 🌤️", "{song}{by} – tap karke suno."),
        ("Dopahar ka rattle 🦴", "Suno: {song}{by}."),
        ("Office mein haddi-break 💼", "{song}{by}. Bas ek gaana!"),
        ("Dopahar ki chai-break ☕", "{song}{by} ke saath."),
        ("Thoda break banta hai 💀", "{song}{by} – volume up!"),
        ("Dopahar mein crypt se ek gaana 🪦", "{song}{by}. Tap karo."),
        ("Aadha din ho gaya 🕑", "Ab suno {song}{by} 🎧"),
        ("Kaam thoda side mein rakho 🦴", "{song}{by} – 3 minute ka sukoon."),
    ],
    "song_playlist": [
        ("Aapki playlist se 🎵", "\"{playlist}\" se: {song}{by}. Phir se suno!"),
        ("\"{playlist}\" yaad hai? 📀", "Aaj usme se suno: {song}{by}."),
        ("Aapki banayi playlist 💜", "\"{playlist}\" ka ye gaana: {song}{by}."),
        ("Apni crypt se ek gaana 🦴", "{song}{by} – \"{playlist}\" se."),
        ("\"{playlist}\" bula rahi hai 💀", "{song}{by}. Tap karke suno."),
        ("Aapki playlist ki dhool jhaadi 🦴", "\"{playlist}\" se nikla: {song}{by}."),
        ("\"{playlist}\" ka ek moti 💎", "{song}{by} – phir se suno."),
        ("Khud ki banayi dhun 🎧", "\"{playlist}\" se: {song}{by}."),
        ("\"{playlist}\" se haddi-hilau gaana 🎶", "{song}{by}. Ek baar aur!"),
        ("Playlist ka hidden gem 🦴", "\"{playlist}\" mein tha: {song}{by}."),
        ("Aapki pasand, aapki playlist 💜", "{song}{by} – \"{playlist}\" se."),
        ("\"{playlist}\" kholo 📀", "Shuruaat {song}{by} se karo."),
        ("Apni playlist mein jhaanko 👀", "\"{playlist}\": {song}{by}."),
        ("Kabristan se aapki playlist 🪦", "\"{playlist}\" ka {song}{by} suno."),
    ],
    "song_evening": [
        ("Shaam ka mood 🌆", "{song}{by}. Haddiyan relax karo."),
        ("Shaam ki chai aur ye gaana ☕", "{song}{by} – tap karke suno."),
        ("Din khatam, gaana shuru 🎧", "{song}{by} se thakaan utaro."),
        ("Shaam ho gayi, skeleton 🌇", "{song}{by} aapka wait kar raha hai."),
        ("Evening rattle 🦴", "{song}{by}. Ek baar zaroor suno!"),
        ("Suraj dooba, haddiyan jaagi 🌅", "Suno: {song}{by}."),
        ("Ghar wapas? Gaana on 🏠", "{song}{by} – volume thoda up."),
        ("Shaam ki dhun 🎶", "{song}{by}. Khopdi ko sukoon milega."),
        ("Traffic mein phase ho? 🚗", "{song}{by} se time pass karo 🦴"),
        ("Kabristan mein shaam 🪦", "{song}{by} – haddiyon ka favourite."),
        ("Shaam rangeen karo 💜", "{song}{by}. Tap karo."),
        ("Thakaan bhagao 🦴", "{song}{by} – shaam ka perfect gaana."),
        ("Evening vibes 🌆", "{song}{by} ke saath shaam bitao."),
        ("Shaam ka special 💀", "Aaj shaam: {song}{by}."),
    ],
    "song_artist": [
        ("{artist} ki aawaz se haddiyaan naach uthengi 🎤", "Suno {song} – aapke liye chuna."),
        ("Aapke favourite {artist} 🦴", "{song} – ek baar aur suno."),
        ("{artist} ka gaana 🎶", "Aap {artist} itna sunte ho, ye bhi suno: {song}."),
        ("{artist} fans ke liye 💜", "{song}. Tap karke abhi suno!"),
        ("Aaj thoda {artist} ho jaye? 🎧", "{song} ready hai."),
        ("{artist} wapas aa gaye 💀", "{song} – aapki pasand ka gaana."),
        ("Khopdi mein {artist} 🎤", "Suno {song}, haddiyan hil jayengi."),
        ("{artist} ki shaam 🌆", "{song}. Tap karo aur suno."),
        ("Crypt mein {artist} baj rahe hain 🦴", "{song} – suno abhi."),
        ("{artist} ka jaadu 🎶", "{song} aapka wait kar raha hai."),
        ("{artist} + aapki haddiyan = 🔥", "Suno {song}."),
        ("Aapke top artist: {artist} 🎤", "Aaj suno {song}."),
        ("{artist} ki dhun, Marrow pe 💀", "{song}. Ek baar zaroor!"),
        ("Bas {artist} chahiye? 🦴", "Ye lo: {song}."),
    ],
    "song_night": [
        ("Sone se pehle haddiyon ko aaram 🌙", "{song}{by}. Aaram se suno, phir so jao."),
        ("Good night, skeleton 💤", "Din ka last gaana: {song}{by}."),
        ("Raat ki shanti 🌙", "{song}{by} – khopdi ko sukoon."),
        ("Kabristan so raha hai 🪦", "Aap bhi suno: {song}{by} 💤"),
        ("Raat ka gaana 🎵", "{song}{by}. Lights off, volume low 😌"),
        ("Haddiyan thak gayi? 😴", "Sone se pehle: {song}{by}."),
        ("Chaand nikla, gaana bhi 🌕", "{song}{by} – aaram se suno."),
        ("Lori, Marrow style 🦴", "{song}{by}. Shubh ratri!"),
        ("Raat ki dhun 🌌", "{song}{by} – phir mobile side mein."),
        ("Din khatam, haddiyan off 💤", "Last gaana: {song}{by}."),
        ("Crypt ki raat 🌙", "{song}{by}. Meethe sapne!"),
        ("Neend se pehle ek gaana 🛌", "{song}{by} – halka sa."),
        ("Raat ho gayi ✨", "Sone se pehle suno: {song}{by}."),
        ("Shhh… raat ka gaana 🤫", "{song}{by}. Good night 🦴"),
    ],
    "song_old_favourite": [
        ("Kabristan se ek purana favourite nikla 🦴", "{song}{by} – kab se nahi suna!"),
        ("Purana favourite 💜", "{song}{by}. Ek baar aur?"),
        ("Yaad hai ye gaana? 🎵", "{song}{by}. Aapne like kiya tha, phir se suno!"),
        ("Dhool hata ke laaye hain 🦴", "Aapka purana favourite: {song}{by}."),
        ("Ye gaana aapko miss kar raha hai 🥺", "{song}{by}. Tap karo."),
        ("Ek purani yaad 🎶", "{song}{by} – kabhi bahut suna tha."),
        ("Crypt se wapas aaya 💀", "{song}{by}. Pehchana?"),
        ("Purani haddi, wahi josh 🦴", "{song}{by} – phir se suno."),
        ("Throwback time ⏪", "{song}{by}. Aapka liked gaana."),
        ("Kab se nahi suna? 🤔", "{song}{by} wait kar raha hai."),
        ("Like kiya, phir bhool gaye? 💜", "{song}{by} – yaad dilate hain."),
        ("Qabr se ek gaana jaaga 🪦", "{song}{by}. Ek baar suno!"),
        ("Purani yaadon ki dhun 🎵", "{song}{by} – aapka liked gaana."),
        ("Wahi purana pyaar 💀", "{song}{by} – phir se baja do."),
    ],
    "song_popular": [
        ("Marrow pe trending 🔥", "Is hafte sab sun rahe hain: {song}{by}."),
        ("Sab skeletons yahi sun rahe hain 💀", "{song}{by}. Aap bhi suno!"),
        ("Is hafte ka hit 🔥", "{song}{by} – ek baar try karo."),
        ("Trending gaana 📈", "{song}{by}. Tap karke suno."),
        ("Kuch naya suno? 🎵", "Is hafte Marrow pe hit: {song}{by}."),
        ("Kabristan ka top gaana 🪦", "{song}{by} – sab ki haddiyan hil rahi hain."),
        ("Pura crypt naach raha hai 🦴", "Is hafte ka hit: {song}{by}."),
        ("Haddiyon ka chart-topper 📊", "{song}{by}. Aap bhi suno."),
        ("Marrow ka hot pick 🌶️", "{song}{by} – sab sun rahe hain."),
        ("Ye gaana chha gaya hai 💀", "Marrow pe is hafte: {song}{by}."),
        ("Sabki khopdi mein ye gaana 🎧", "{song}{by}. Tap karo!"),
        ("Is hafte ka number 1 🥇", "{song}{by} – suno kyun sab dewaane hain."),
        ("Naya try karo 🦴", "Marrow listeners ka favourite: {song}{by}."),
        ("Sab bol rahe hain, ye suno 🔥", "{song}{by}."),
    ],
    # ---------- reminders / recap ----------
    "come_back": [
        ("Haddiyon pe dhool jam rahi hai 🥺", "{days} din se kuch nahi suna. Ek gaana?"),
        ("{days} din se crypt shaant hai 🪦", "Ek gaana ho jaye? Tap karo."),
        ("Marrow aapko miss kar raha hai 💀", "Bas ek gaana? Aapke gaane ready hain."),
        ("Kahan ho, skeleton? 👀", "{days} din se music band hai. Wapas aao!"),
        ("Khopdi mein sannata 🤫", "{days} din ho gaye. Chalo kuch sunte hain!"),
        ("Bahut din ho gaye 🥺", "Aapke favourite gaane wait kar rahe hain 🦴"),
        ("Haddiyan akad gayi hongi 🦴", "{days} din se koi gaana nahi. Hilao unhe!"),
        ("Kabristan bula raha hai 🪦", "Aapki playlist ready hai. Ek gaana?"),
    ],
    "recap": [
        ("Pichhle hafte haddiyan {duration} naachi 🎧", "Hafte ka hisaab ready hai.{top} Tap karke dekho."),
        ("Weekly bone report 🦴", "Pichhle hafte aapne {duration} gaane sune.{top}"),
        ("Hafte ka hisaab 📊", "{duration} music.{top} Poori report dekho."),
        ("Kya hafta tha, skeleton! 🎶", "Aapne {duration} gaane sune.{top}"),
        ("Aapki weekly report ready hai 💀", "Pichhle hafte {duration} music.{top}"),
        ("Crypt ka weekly scorecard 🪦", "{duration} tak haddiyan hili.{top}"),
        ("Hafte bhar ka rattle 🦴", "Aapne {duration} music suna.{top} Stats dekho."),
        ("Pichhla hafta, ek nazar mein 👀", "{duration} gaane.{top} Tap karo."),
    ],
    # ---------- app news / admin ----------
    "app_release": [
        ("Naya Marrow aa gaya 🦴", "Version {version} ready hai. Marrow kholo aur update karo."),
        ("Marrow {version} aa gaya ✨", "Naye features! Marrow kholo aur update karo."),
        ("Update ready hai 🔔", "Marrow {version} aa gaya. Abhi update karo."),
        ("Fresh update 🦴", "Marrow {version} – kholo aur update karo."),
        ("Marrow update 🎉", "Version {version} aa gaya. Kholo aur update karo."),
        ("Marrow ki haddiyan upgrade hui 🦴", "Version {version} aa gaya. Kholo aur update karo."),
        ("Naya version, naya josh 💀", "Marrow {version} ready hai. Update karo."),
        ("Crypt mein kuch naya 🎁", "Marrow {version} aa gaya. Kholo aur dekho."),
    ],
    "test": [
        ("Marrow se test 🔔", "Notifications is phone pe aa rahe hain. Tap karke Admin kholo."),
    ],
}


def pick(kind: str, rng=random, **values) -> tuple[str, str]:
    """A random (title, body) of `kind` with the placeholders filled in (one text for everyone: app news, test)."""
    title, body = rng.choice(TEXTS[kind])
    return title.format(**values), body.format(**values)


def _order(kind: str, user_id, n: int) -> list[int]:
    order = list(range(n))
    random.Random(f"marrow-push:{user_id}:{kind}").shuffle(order)
    return order


def variant_index(kind: str, user_id, seq: int) -> int:
    """The variant of `kind` this listener gets at step `seq` (local day number for the daily songs): their own fixed
    shuffled order, walked one step per day, so ANY len(variants) consecutive steps show all different variants."""
    n = len(TEXTS[kind])
    return _order(kind, user_id, n)[max(0, int(seq)) % n]


def pick_for(kind: str, user_id, seq: int, avoid=(), **values) -> tuple[str, str]:
    """(title, body) for this listener at step `seq`; a title in `avoid` (already sent to them today) is stepped past."""
    variants = TEXTS[kind]
    first = None
    for step in range(len(variants)):
        title, body = variants[variant_index(kind, user_id, seq + step)]
        out = (title.format(**values), body.format(**values))
        if first is None:
            first = out
        if out[0] not in avoid:
            return out
    return first
