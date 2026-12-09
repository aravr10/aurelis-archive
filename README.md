# Aurelis Archive

A private anime and manhwa journal you can run on your own computer. It uses Node.js, SQLite, and AniList's public GraphQL API. No API key or third-party package install is needed.

## Start

1. Install Node.js 22 or newer.
2. In this folder, run `node server.mjs` (or `npm start` if npm is installed).
3. Open [http://localhost:4173](http://localhost:4173) and create an account.

Your database is created at `data/framebyframe.sqlite`. Keep a copy of that file for a full local backup, or use Profile & data → Export library JSON. The server binds to `127.0.0.1` and is intended for personal use on this computer. Accounts and sessions are local to this app; this is not a public hosted service. Use a unique password.

## What is included

- Local accounts with scrypt password hashes, private per-user library data, and HTTP-only session cookies.
- AniList search for anime and manga metadata, with manual title creation and editable cover URLs.
- Library tracking, statuses, ratings, dates, progress, reviews, spoiler flags, custom tags, and favorites.
- Combined search and filters, custom collections, statistics, and JSON import/export.

AniList search requires an internet connection. If it is unavailable, use Add manually. Cover image URLs must be reachable from your browser. This app does not require AniList credentials.

## Notes

This is a local single-computer application. For access over a network or deployment to the public internet, it needs production hosting, HTTPS, secure cookie configuration, account recovery, rate limiting, and a managed database. Do not expose this development server directly to the internet.
