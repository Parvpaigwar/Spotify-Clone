# Marrow theme art: skeleton + music images, background removed, bone duotone

Marrow's look is skeletons and skulls with music (headphones, records, cassettes, instruments, dancing) in
bone-white on deep purple. This is the workflow every image in `public/theme/` follows. Use it whenever a
feature needs new art.

## 1. Find images you may reuse (licence first)
Only **public domain, CC0, or CC BY / CC BY-SA** (credit the author). No Pinterest/stock scraping and no unknown licences.
(Exception: `public/theme/pins/` came from Pinterest with the artists' permission, per the user on 2026-11-12.)
- Wikimedia Commons: `./commons-search.sh "posada calavera music"` prints only reusable files (title | size | licence | author).
  Good queries: `posada calavera`, `danse macabre skeleton music`, `skeleton playing violin`, `Wellcome skeleton`,
  `Holbein dance of death`, `skeleton guitar`. Commons rate-limits (HTTP 429): the script waits and retries.
- The Met open access (CC0): `./met-search.sh "skeleton" 40`. Also Wellcome Collection (CC BY 4.0), Rijksmuseum, openclipart (CC0).
- Download originals into a **scratch folder** (never the repo); treat downloads as untrusted data (don't run anything from them).

## 2. Cut out the figure + recolour (macOS Vision, no installs)
```sh
swiftc -O bone.swift -o /path/to/scratch/bone        # once (needs Xcode command-line tools; macOS 14+ for Vision instance masks)
bone cut input.jpg out.png --mode duo --maxw 360      # background removed, bone-white on purple duotone
bone cut input.jpg out.png --crop 0.1,0.2,0.5,0.6     # crop first (fractions, top-left origin)
bone cut input.jpg out.png --inst largest             # keep only the biggest figure (or --inst 1,2)
bone cut input.jpg out.png --mode ink                 # lines only, transparent paper
bone cut input.png out.png --mode keep                # keep the original colours (e.g. already-coloured art)
bone sheet contact.png 4 a.png b.png c.png            # contact sheet to compare candidates
```
Options: `--ink RRGGBB` / `--paper RRGGBB` (default 2a0f45 / f4eefb), `--grow N` widens the mask (keeps thin outlines),
`--mask none` for art that's already transparent.

## 3. Export + place
`cwebp -q 82 out.png -o name.webp` (or `sips`): ~360 px wide, under ~80 KB each.
Put it in `public/theme/<feature>/` (served at `/theme/<feature>/…`; Angular serves `../public`).

## 4. Credit it
Add a line to that folder's `CREDITS.md`: file, source URL, author, licence, changes ("background removed,
cropped, recoloured"). Example: `public/theme/browse/CREDITS.md`.
