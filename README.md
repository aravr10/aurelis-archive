# Aurelis Archive

A private anime and manhwa journal with a cinematic dark interface. The static frontend is deployed through GitHub Pages. Firebase Authentication and Cloud Firestore provide accounts and private, cross-device libraries. AniList supplies searchable title metadata.

## Firebase setup

The Firebase project `aurelis-archive` is connected and ready to use:

- Email/password and Google sign-in are enabled.
- `aravr10.github.io` is authorized for OAuth sign-in.
- Cloud Firestore uses the Toronto (`northamerica-northeast2`) region and the owner-only rules in [`firestore.rules`](firestore.rules).
- The project's Firebase web configuration is in [`public/firebase-config.js`](public/firebase-config.js). These browser values are public by design; never put Admin SDK credentials or service-account JSON in this repository.

The project currently uses Firebase's Spark no-cost plan. Running `npm start` on localhost continues to use the existing SQLite backend; Pages uses Firebase Authentication and Firestore.

## GitHub Pages deployment

The workflow at `.github/workflows/deploy-pages.yml` builds and deploys on every push to `main`. GitHub Pages is configured to use **GitHub Actions** and publishes the site at:

`https://aravr10.github.io/aurelis-archive/`

This is a project site, so static assets use relative paths and the app keeps page navigation in the URL hash. Reloading a selected page restores that view. GitHub Pages sites are public even when their source repository is private. GitHub Pages also advises against using Pages for sensitive transactions such as sending passwords; for a production login site, Firebase Hosting is the safer hosting choice. See [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits). Private-repository Pages hosting requires GitHub Pro, Team, or Enterprise; GitHub Free supports Pages from public repositories.

## Accounts and data

- Register with an email, display name, and password, or use Google sign-in.
- Password reset uses Firebase Authentication's email flow.
- Firestore stores profiles, titles, progress, ratings, reviews, tags, favorites, and collections under `users/{uid}`. The supplied security rules restrict each account to its own document paths.
- To move an existing local library, run `npm start` while `public/firebase-config.js` is blank, sign into the local SQLite account, and use **Profile & data → Export library JSON**. After configuring Firebase and deploying, create a Firebase account and use **Import JSON**. Library entries and collections migrate; local usernames and password hashes do not, so create a Firebase account for each person first.
- The AniList search calls its public GraphQL API directly from the browser. If search is unavailable, titles can still be entered manually.

## Local development

Install Node.js 22 or newer. `npm run build` copies the static frontend to `dist/`; `npm start` serves the site locally. On localhost, the original SQLite server remains available as a fallback. The Pages workflow publishes only `dist/`, so no traditional backend server is deployed.
