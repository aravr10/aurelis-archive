# Aurelis Archive

Aurelis Archive is a personal anime and manhwa library with a dark, artwork-led interface. Firebase Authentication and Cloud Firestore keep accounts and libraries in sync. AniList provides searchable title metadata.

## Firebase project

The web app is configured for the Firebase project `aurelis-archive`. Firestore is in Toronto (`northamerica-northeast2`); Email/Password and Google sign-in are enabled. The public web app configuration lives in [`public/firebase-config.js`](public/firebase-config.js). Firebase web API keys identify the project and are expected in a browser app. Never commit service-account files, Admin SDK credentials, or other private keys.

The app's personal library and basic email/Google authentication work on Firebase Spark. Community actions, username reservations and sign-in, public library sync, notifications, report handling, and the admin console use Cloud Functions. Firebase currently requires the **Blaze** plan to deploy Cloud Functions. This repository is prepared for that deployment, but billing has not been changed and those functions are not live yet. The app keeps basic library and email authentication available before deployment; social and admin actions require the functions to be deployed.

### Deploy Firebase rules, indexes, and functions

From the repository root, after enabling Blaze in Firebase Console:

1. Install the Firebase CLI and sign in with the Google account that owns the project.
2. Install the Functions packages with `npm install --prefix functions`.
3. Create `functions/.env.aurelis-archive` (this file is git-ignored) containing `FIREBASE_WEB_API_KEY=` followed by the web API key from `public/firebase-config.js`. This lets the username sign-in function validate passwords with Firebase Authentication.
4. Deploy with `firebase deploy --only firestore:rules,firestore:indexes,functions --project aurelis-archive`.
5. Sign into the app with the verified Google account `aravraina09@gmail.com`, open **Admin center**, and choose **Initialize administrator role**. The server verifies this exact email before assigning the Firebase custom claim. Sign out and back in if the browser does not refresh the claim.

The administrator role is a Firebase Auth custom claim set only by the Admin SDK. Browser-side email checks only decide whether to show the initialization prompt; every privileged operation is checked again by the server and written to `adminAudit`.

### Community data and privacy

- Private profiles, entries, collections, follows, blocks, and notifications live under `users/{uid}`.
- The public directory reads `publicProfiles/{uid}` documents, which intentionally omit email addresses.
- Public library copies live under `publicLibrary/{uid}` and are generated from a safe field allowlist. Personal notes are never copied there.
- Posts, comments, reactions, announcements, reports, and activity are stored in separate Firestore collections. Callable Functions handle rate-limited writes and moderation actions.
- [`firestore.rules`](firestore.rules) denies client writes to privileged records and restricts private user data to its owner. Deploy these rules before enabling the community UI for other users.

## GitHub Pages

The workflow at `.github/workflows/deploy-pages.yml` builds and deploys on pushes to `main`. The website is published at:

[`https://aravr10.github.io/aurelis-archive/`](https://aravr10.github.io/aurelis-archive/)

GitHub Pages publishes the static frontend only; it does not deploy Firebase Functions. The Pages site is public even when its source repository is private. For password based production sign-in, Firebase Hosting is the safer deployment choice because GitHub Pages is static hosting.

## Local development

Use Node.js 22 or newer. Run `npm run build` to create `dist/`; `npm start` starts the existing local SQLite server. The Pages build copies `public/` to `dist/` and writes `.nojekyll`.

## Library migration

Use **Profile & data → Export library JSON** on the old install, sign into the Firebase account that should own the imported data, and use **Import JSON**. Entries and collections are imported; local password hashes are not migrated.
