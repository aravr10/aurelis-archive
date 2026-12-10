# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People who track anime and manhwa, plus readers who choose to participate in a shared community. The user confirmed the product should balance personal tracking and community use.

## Product Purpose

Aurelis Archive helps people keep a reliable record of series they plan to watch or read, are following, and have completed. It stores personal ratings, reviews, notes, progress, favorites, and collections. Community functions support discovery and discussion. Success means a user can maintain an accurate personal archive and optionally find useful recommendations or conversations.

## Positioning

One archive covers episodic anime and chapter-based manhwa while keeping the tracking units and completion statistics distinct.

## Operating Context

Users add series from external metadata or manually, update progress, rate and review works, organize collections, and can use community/profile tools. Desktop and mobile browsers are supported. The primary hosted site is GitHub Pages.

## Capabilities and Constraints

- Existing application: vanilla JavaScript, static frontend, Firebase Authentication and Cloud Firestore; local development also has a SQLite server.
- AniList is the current title search provider. Preserve real source data and distinguish unknown totals from known totals.
- The Firebase project is `aurelis-archive`, Spark plan at last confirmed state; Cloud Functions require Blaze and were not deployed as of this product record.
- Keep existing user records and authentication working. Firebase Auth UIDs are stable identity keys; usernames are editable labels.
- Private notes and private library settings must not leak into public profile projections.
- Community and profile visibility are user-controlled. Administrative authority must be enforced by trusted backend code.
- The mascot expression sheet provided by the user is a confirmed brand asset.
- Messaging, profile and cover uploads, discovery recommendations, and community manhwa ratings are implemented in the client and Firebase rules/functions. Cloud Functions and Storage still need to be deployed in the Firebase project before those hosted actions are available to other users.

## Brand Commitments

The product name is Aurelis Archive. Preserve the supplied Aurelis mascot sheet and its five expressions. The user wants an anime/manhwa-specific identity with a premium, cinematic feel, and a balanced emphasis on personal archive and community.

## Evidence on Hand

- Existing Firebase configuration and app code in `public/`.
- User-provided mascot expression sheet, copied into `public/mascot-expression-sheet.png`.
- Real user libraries and community records may exist in Firebase; never substitute sample records for them.

## Product Principles

- Progress stays accurate and uses the right unit for the medium.
- Unknown metadata remains unknown instead of being guessed.
- Personal tracking remains useful without community participation.
- Private data stays private by default unless a user opts in.
- Trust-sensitive operations are enforced by Firebase rules or trusted server code.
