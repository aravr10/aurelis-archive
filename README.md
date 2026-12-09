# Aurelis Archive

A private anime and manhwa journal with a cinematic dark interface. The static frontend is deployed through GitHub Pages. Firebase Authentication and Cloud Firestore provide accounts and private, cross-device libraries. AniList supplies searchable title metadata.

## Configure Firebase once

1. Create a project in the [Firebase console](https://console.firebase.google.com/).
2. In **Project settings → General**, add a **Web app** and copy its Firebase configuration.
3. Put the `apiKey`, `authDomain`, `projectId`, and `appId` values into `public/firebase-config.js`. Firebase's web configuration is visible to site visitors by design; it is not a service-account key. Never put Admin SDK credentials or service-account JSON in this repository.
4. In **Authentication → Sign-in method**, enable **Email/Password**. Enable **Google** too if you want Google sign-in.
5. In **Authentication → Settings → Authorized domains**, add `aravr10.github.io` (and the hostname of any custom domain). The repository subpath is not part of this domain.
6. In **Firestore Database**, create a database, then publish the rules in [`firestore.rules`](firestore.rules) from the Firestore **Rules** tab.
7. Commit and push the real web configuration in `public/firebase-config.js`. The GitHub Actions build needs no Firebase secret because these browser configuration values are public.

Until the Firebase values and Firestore rules are configured, the GitHub Pages site deploys but cloud sign-in and library storage stay disabled with a setup message. Running `npm start` on localhost continues to use the existing SQLite backend when Firebase is not configured.

## GitHub Pages deployment

The workflow at `.github/workflows/deploy-pages.yml` builds and deploys on every push to `main`. In the repository, open **Settings → Pages** and choose **GitHub Actions** as the build and deployment source. The first successful workflow run publishes the site at:

`https://aravr10.github.io/aurelis-archive-recovery/`

This is a project site, so static assets use relative paths and the app keeps page navigation in the URL hash. Reloading a selected page restores that view. GitHub Pages sites are public even when their source repository is private. GitHub Pages also advises against using Pages for sensitive transactions such as sending passwords; for a production login site, Firebase Hosting is the safer hosting choice. See [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits). Private-repository Pages hosting requires GitHub Pro, Team, or Enterprise; GitHub Free supports Pages from public repositories.

## Accounts and data

- Register with an email, display name, and password, or use Google sign-in.
- Password reset uses Firebase Authentication's email flow.
- Firestore stores profiles, titles, progress, ratings, reviews, tags, favorites, and collections under `users/{uid}`. The supplied security rules restrict each account to its own document paths.
- To move an existing local library, run `npm start` while `public/firebase-config.js` is blank, sign into the local SQLite account, and use **Profile & data → Export library JSON**. After configuring Firebase and deploying, create a Firebase account and use **Import JSON**. Library entries and collections migrate; local usernames and password hashes do not, so create a Firebase account for each person first.
- The AniList search calls its public GraphQL API directly from the browser. If search is unavailable, titles can still be entered manually.

## Local development

Install Node.js 22 or newer. `npm run build` copies the static frontend to `dist/`; `npm start` serves the site locally. On localhost, the original SQLite server remains available as a fallback. The Pages workflow publishes only `dist/`, so no traditional backend server is deployed.
