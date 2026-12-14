"""What Marrow's push notifications say: several (title, body) variants per kind, one picked at random.
Marrow's voice: bones, skeletons, crypt, dust, rattle; playful but clear and short. Light on emoji. Never the name
of a streaming service. Placeholders: {name} {title} {song} {by} {days} {duration} {top} {version}
({by} = " by <artist>" or ""; {top} = ", top artist <X>" or "")."""

import random

TEXTS: dict[str, list[tuple[str, str]]] = {
    "follow": [
        ("{name} followed you", "A new skeleton in your crew. See what they're digging up."),
        ("{name} is following your bones", "Rattle back: see what they play in Friends."),
        ("New friend in the crypt", "{name} followed you. Say hi with a song."),
        ("{name} wants to hear what you dig", "They followed you. Peek at their plays in Friends."),
        ("Your graveyard got livelier", "{name} followed you."),
    ],
    "jam_join": [
        ("{name} joined your Jam", "Two skeletons, one song. You're listening together now."),
        ("{name} hopped into your Jam", "The crypt's dance floor just got busier."),
        ("Your Jam is rattling 🦴", "{name} joined in. Pick something good."),
        ("{name} is in your Jam", "Every song you play, they hear too."),
    ],
    "blend_join": [
        ("{name} joined your Bone Blend", "\"{title}\" just mixed in their taste."),
        ("Fresh bones in \"{title}\"", "{name} joined. Your Blend has new songs from both of you."),
        ("{name} blended in", "\"{title}\" now rattles with their favourites too."),
        ("Your Blend grew a skeleton", "{name} joined \"{title}\". Go see the mix."),
    ],
    "playlist_saved": [
        ("{name} saved your playlist", "\"{title}\" is in their library now."),
        ("Your playlist got dug up", "{name} saved \"{title}\". Good taste travels."),
        ("\"{title}\" has a new fan", "{name} added it to their library."),
        ("{name} kept your bones", "They saved \"{title}\" for later."),
    ],
    "song_of_day": [
        ("Today's bone-shaker 🦴", "{song}{by}. Give it a spin."),
        ("Song of the day", "{song}{by}, dug up just for you."),
        ("Dusted off for you", "You haven't played {song} in a while. Today's the day."),
        ("Something to rattle to", "{song}{by}. Tap to play."),
        ("Straight from your crypt of favourites", "{song}{by} is waiting for you."),
    ],
    "come_back": [
        ("Your bones are gathering dust", "It's been {days} days. One song?"),
        ("The crypt is too quiet", "No music for {days} days. Let's fix that."),
        ("Rattle those bones", "{days} days without a song. Your favourites miss you."),
        ("Knock knock, it's Marrow 💀", "Your songs are waiting. Just one?"),
        ("Still alive in there?", "It's been {days} days. Come back for a tune."),
    ],
    "recap": [
        ("Your week in bones", "{duration} of music{top}. Tap for your stats."),
        ("Week's up, skeleton", "You rattled through {duration} of music{top}."),
        ("Your weekly bone report 🦴", "{duration} listened{top}. See the rest."),
        ("Last week in the crypt", "{duration} of music{top}. Not bad for a skeleton."),
    ],
    "app_release": [
        ("A new Marrow is out", "Version {version} is ready. Open Marrow to update."),
        ("Fresh bones are here", "Marrow {version} just rose from the grave. Open it to update."),
        ("Marrow {version} is out 🦴", "New tricks for old bones. Open Marrow to update."),
        ("Update time in the crypt", "Version {version} is waiting. Open Marrow to get it."),
    ],
    "test": [
        ("Test from Marrow", "Push notifications reach this phone. Tap to open Admin."),
    ],
}


def pick(kind: str, rng=random, **values) -> tuple[str, str]:
    """A random (title, body) of `kind` with the placeholders filled in."""
    title, body = rng.choice(TEXTS[kind])
    return title.format(**values), body.format(**values)
