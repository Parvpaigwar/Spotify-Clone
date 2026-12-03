# Marrow landing page: design plan (v2, 2026-12-02)

Developer's brief: easy to understand, clean, professional, aesthetic; keep Marrow's dark-purple vibe but drop
most of the bone slang and the visual noise, so a first-time visitor knows in five seconds what Marrow is
(a free music player for the web and Android) and how to get it. v1 (spinning CSS vinyl, bone dust, ticker,
bento grid with animations, starter-playlist section) was replaced.

1. Hero: one plain headline ("Play any song. Sing every word."), one sentence saying what Marrow is, two
   buttons (web player, Android app), three ticks (Free · No ads · No install for the web). Right side: the
   real app in a browser frame with the phone app overlapping. Phones see only the phone screenshot.
2. Facts strip: four short promises (full songs, live lyrics, one account, endless radio).
3. Features: four alternating rows, each a real screenshot + a short heading + one or two sentences;
   then a 6-cell grid of smaller features with line icons.
4. Download: Web player vs Android app cards. The APK button is a plain link to /download/marrow.apk
   (Caddy redirects to the newest GitHub release); the GitHub API only adds version, size and SHA-256 (+ Copy),
   and only a definite "no release" answer turns it into "Coming soon". iPhone visitors get a note to use the
   web player. Three install steps (download → allow installs → open and sign in).
5. FAQ: free? account? web vs app? iPhone? Play Store? updates? (native <details>, one open at a time).
6. Closing card with the purple skeleton (the one bit of vibe kept on purpose) and the two buttons.
7. Style: near-black #0a0710, violet #a675ff accent, pink #ff5caa only for the Android button; Inter for
   everything, Unbounded only in the logo word; thin 1px lines instead of glows; no animation loop, only
   fade-in on scroll (off with prefers-reduced-motion).
8. Rules: no YouTube wording, no research wording, no invented numbers; real alt text, visible focus,
   no horizontal scroll at 360–1440 px. Phones get a small sticky "Open" bar between the hero and Download.

## v3 direction (developer, 2026-12-02): "a lot to offer" without feeling crowded
- The page should feel like a cool, calm, premium product site that clearly has a LOT to offer, never like a
  wall of features. Rich through quality (real videos, big crisp screenshots, motion), not through quantity on screen.
- 3–4 hero USPs get the big treatment (full-width video / large device shots, one heading, one line each).
- Everything else is shown compactly but still visual: a tabbed or swipeable showcase (one screen at a time,
  tap a tab to switch), and a tidy "and much more" grid of small cards, each with its own mini screenshot.
- Lots of empty space, one accent colour, the same device frames everywhere, consistent spacing scale.
- Short copy: a heading of a few words + one line. No paragraphs, no slang walls.
- Phones: one column, swipe carousels for showcases, videos sized to the screen, sticky "Open" bar.
