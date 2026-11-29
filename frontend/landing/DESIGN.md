# Marrow landing page: design plan

Research notes (patterns that make music-app / product landings feel premium: Spotify Wrapped microsites, Linear,
Arc, Apple product pages, Teenage Engineering): one bold idea in the hero with real motion, the real product shown
early in device frames, scroll-driven storytelling instead of walls of text, a bento grid of features, and tiny
interactions everywhere (hover tilt, glows, cursor-aware light). Marrow's twist: everything is made of bones.

1. Hero: a pure CSS 3D vinyl record (grooves, sheen, skull label = the Marrow logo) spinning in perspective on a canvas of drifting "bone dust" particles, with the skeleton pins floating around it in mouse/scroll parallax. Headline "Music you feel in your bones." in Unbounded 800, two CTAs (web player, Android app).
2. Colour: near-black #08050d → #140a26 → #2a1350 gradients, violet #b07cff/#c39bff → #9b5cff accents, bone white #f4eefb text, pink #ff5caa only for small sparks (live dot, one highlight word).
3. Type: Unbounded (display, heavy, tight tracking) + Inter (body), loaded from Google Fonts with display=swap; fluid sizes with clamp().
4. Product showcase: real screenshots of the app in a CSS browser/laptop frame and two CSS phone frames; frames tilt in 3D following the pointer and settle as you scroll (perspective + rotateX/Y driven by a CSS variable).
5. Demo videos: 2 short muted looping MP4/WebM screen recordings of the real app (home scroll, song page with lyrics), lazy-loaded with posters, played only while in view.
6. Bento grid of 7 features (synced karaoke lyrics with a live lyric ticker, the ride/vehicle mood, skull playlist covers, Spotify import, endless radio, screen-off playback, research panel), each tile with its own small visual or animation.
7. "Two ways to listen": Web vs Android cards; the APK button checks /download/marrow.apk with a HEAD request and turns into "Coming soon: the APK is being forged" when it is missing.
8. Research section: short and honest (a research project comparing how music apps get their catalog, audio and lyrics), with an animated pipeline diagram (Catalog → Audio → Lyrics) in bone style.
9. Motion system: IntersectionObserver reveals (fade + rise + blur), one rAF loop for parallax/particles that pauses when off-screen or the tab is hidden; prefers-reduced-motion = no spinning, no particles, no parallax, static posters instead of videos.
10. Performance & a11y: no framework, one CSS + one JS file, WebP images, lazy media, real alt text, visible focus rings, AA contrast, no horizontal scroll at 390–1440 px, no YouTube wording and no invented numbers.
