# Aurelis Archive — Design Direction

## Product truth
Aurelis Archive is for readers who balance personal anime/manhwa tracking with finding and discussing stories alongside other readers. The core action is recording a story and returning to it; the community helps people discover what to read or watch next.

## Direction
**The observatory archive.** A quiet, cinematic archive for story collectors: deep navy and ink-plum surfaces, restrained violet light, warm paper-gold details, and cover art treated as the primary color source. The mascot is the archive's friendly guide, used in empty states and gentle moments rather than as decoration on every screen.

## Design contract
- Lead with the title artwork and personal progress; keep ratings and reviews visibly personal.
- Separate anime episodes from manhwa chapters in every summary and progress label.
- Use one consistent app shell, sidebar, page heading, spacing scale, card language, and status vocabulary.
- Give community content a readable editorial layout with clear authorship, timestamps, and moderation controls.
- Keep forms legible and grouped by title metadata, personal tracking, and personal writing.
- Keep responsive navigation and keyboard/focus states usable on small screens.
- Motion is brief and functional: page arrival, cover hover, progress feedback, and modal transitions.
- Color contrast must keep muted text and small status controls readable against navy surfaces.

## Visual system in code
The shared visual tokens and layout patterns live in `public/style.css`; app shell and view composition live in `public/index.html`, `public/app.js`, and `public/platform.js`. The original mascot expression sheet is retained at `public/mascot-expression-sheet.png`, with expression crops in `public/mascots/`.

## Current limits
Recommendations, messaging, uploads, and platform-wide ratings use real AniList and opt-in public-library data. The hosted app still needs the documented Firebase rules, Storage, and Cloud Functions deployment before community writes, reports, and uploads become available to other users on Pages.
