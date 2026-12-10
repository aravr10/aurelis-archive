import { firebaseConfig } from './firebase-config.js';
import { discoverCatalog, normalizeTitleKey, searchMetadata } from './metadata.js';

const REQUIRED_CONFIG = ['apiKey', 'authDomain', 'projectId', 'appId'];
const hasConfig = REQUIRED_CONFIG.every(key => Boolean(firebaseConfig[key]?.trim()));
const localBackend = !hasConfig && ['localhost', '127.0.0.1'].includes(window.location.hostname);
let appSdk = {}, authSdk = {}, firestoreSdk = {}, functionsSdk = {}, storageSdk = {}, sdkLoadError = null;

if (hasConfig) {
  try {
    [appSdk, authSdk, firestoreSdk] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js')
    ]);
    [functionsSdk, storageSdk] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js').catch(() => ({})),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-storage.js').catch(() => ({}))
    ]);
  } catch (error) {
    sdkLoadError = error;
  }
}

const { initializeApp } = appSdk;
const {
  GoogleAuthProvider,
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  deleteUser,
  getIdTokenResult,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithCustomToken,
  signInWithPopup,
  signOut,
  updateProfile
} = authSdk;
const {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  query,
  setDoc,
  updateDoc,
  where,
  orderBy,
  limit,
  runTransaction
} = firestoreSdk;

const { getFunctions, httpsCallable } = functionsSdk;
const { getStorage, ref: storageRef, uploadBytes, getDownloadURL, deleteObject } = storageSdk;

const app = hasConfig && !sdkLoadError ? initializeApp({
  storageBucket: firebaseConfig.storageBucket || `${firebaseConfig.projectId}.firebasestorage.app`,
  ...firebaseConfig
}) : null;
const auth = app ? getAuth(app) : null;
const db = app ? getFirestore(app) : null;
const functions = app && getFunctions ? getFunctions(app, 'northamerica-northeast2') : null;
const storage = app && getStorage ? getStorage(app) : null;

const ENTRY_FIELDS = [
  'title', 'media', 'status', 'cover', 'description', 'alt_titles', 'year',
  'creator', 'publishers', 'release_status', 'genres', 'tags', 'rating',
  'progress', 'total', 'started', 'completed', 'notes', 'notes_spoiler',
  'review', 'review_spoiler', 'favorite', 'external_id', 'source_name',
  'source_url', 'reading_url'
];

const RESERVED_NAMES = new Set([
  'admin', 'administrator', 'aurelis', 'moderator', 'mod',
  'support', 'system', 'root', 'help', 'anonymous', 'staff', 'official'
]);
const USERNAME_REGEX = /^[\p{L}\p{N}_-]{3,24}$/u;

const clean = (value, max = 2000) => String(value ?? '').trim().slice(0, max);

function requireFirebase() {
  if (!hasConfig) {
    throw new Error('Firebase is not configured yet. Add your web app values to public/firebase-config.js, then redeploy.');
  }
  if (sdkLoadError) throw new Error('The Firebase SDK could not load. Check your connection and refresh the page.');
}

function friendlyAuthError(error) {
  const messages = {
    'auth/email-already-in-use': 'An account already uses this email. Try signing in instead.',
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/popup-closed-by-user': 'The Google sign-in window was closed before finishing.',
    'auth/unauthorized-domain': 'Add this website hostname to Firebase Authentication authorized domains.',
    'auth/operation-not-allowed': 'Enable this sign-in method in Firebase Authentication settings.',
    'auth/too-many-requests': 'Too many attempts were made. Wait a little, then try again.',
    'auth/missing-email': 'Enter your email address first.',
    'auth/weak-password': 'Choose a password with at least 10 characters.',
    'auth/user-disabled': 'This account has been disabled.',
    'auth/network-request-failed': 'Could not reach Firebase. Check your connection and try again.',
    'permission-denied': 'You do not have permission to perform that action.',
    'storage/unauthorized': 'Storage upload permission was denied. Deploy storage.rules and enable Firebase Storage.',
    'storage/unknown': 'Firebase Storage could not complete the upload. Confirm Storage is enabled in Firebase Console.'
  };
  return messages[error.code] || error.message || 'Firebase could not complete that action.';
}

function profileRef(user) {
  return doc(db, 'users', user.uid);
}

function sanitizeBaseUsername(raw) {
  const cleaned = String(raw || '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 20);
  if (cleaned.length >= 3 && !RESERVED_NAMES.has(cleaned.toLowerCase())) return cleaned;
  return 'reader';
}

async function pickAvailableNames(preferredUsername, preferredDisplayName, uid) {
  const baseUser = sanitizeBaseUsername(preferredUsername);
  const baseDisplay = clean(preferredDisplayName || baseUser, 44) || baseUser;
  for (let attempt = 0; attempt < 10; attempt++) {
    const suffix = attempt === 0 ? '' : attempt <= 4 ? `_${attempt + 1}` : `_${uid.slice(0, 4)}${attempt}`;
    const candidateUser = `${baseUser.slice(0, 24 - suffix.length)}${suffix}`;
    const candidateDisplay = attempt === 0 && !RESERVED_NAMES.has(baseDisplay.toLowerCase())
      ? baseDisplay
      : `${baseDisplay.slice(0, 48 - suffix.length)}${suffix}`;
    const uKey = candidateUser.toLowerCase();
    const dKey = candidateDisplay.normalize('NFKC').toLowerCase();
    if (RESERVED_NAMES.has(uKey) || RESERVED_NAMES.has(dKey)) continue;
    const [uSnap, dSnap] = await Promise.all([
      getDoc(doc(db, 'usernames', uKey)).catch(() => null),
      getDoc(doc(db, 'displayNames', dKey)).catch(() => null)
    ]);
    const uFree = !uSnap?.exists() || uSnap.data()?.uid === uid;
    const dFree = !dSnap?.exists() || dSnap.data()?.uid === uid;
    if (uFree && dFree) {
      return { username: candidateUser, usernameKey: uKey, displayName: candidateDisplay, displayNameKey: dKey };
    }
  }
  const fallback = `reader_${uid.slice(0, 8)}`;
  return { username: fallback, usernameKey: fallback.toLowerCase(), displayName: fallback, displayNameKey: fallback.toLowerCase() };
}

async function ensureProfile(user, preferredName = '') {
  const reference = profileRef(user);
  const publicReference = doc(db, 'publicProfiles', user.uid);
  const [snapshot, publicSnap] = await Promise.all([
    getDoc(reference),
    getDoc(publicReference).catch(() => null)
  ]);

  if (!snapshot.exists()) {
    const names = await pickAvailableNames(
      preferredName.trim() || user.displayName || user.email?.split('@')[0] || 'reader',
      preferredName.trim() || user.displayName || user.email?.split('@')[0] || 'Reader',
      user.uid
    );
    const now = new Date().toISOString();
    const profile = {
      username: names.username,
      usernameKey: names.usernameKey,
      displayName: names.displayName,
      displayNameKey: names.displayNameKey,
      email: user.email || '',
      bio: '',
      avatar: String(user.photoURL || '').slice(0, 1500),
      banner: '',
      favoriteAnime: '',
      favoriteManhwa: '',
      profilePublic: true,
      libraryPublic: false,
      showActivity: true,
      created_at: now,
      updatedAt: now
    };
    await runTransaction(db, async tx => {
      const nameDocRef = doc(db, 'usernames', names.usernameKey);
      const displayDocRef = doc(db, 'displayNames', names.displayNameKey);
      const [nameRes, displayRes] = await Promise.all([tx.get(nameDocRef), tx.get(displayDocRef)]);
      if (nameRes.exists() && nameRes.data().uid !== user.uid) throw new Error('Could not initialize unique username. Try again.');
      if (displayRes.exists() && displayRes.data().uid !== user.uid) throw new Error('Could not initialize unique display name. Try again.');
      tx.set(nameDocRef, { uid: user.uid, createdAt: serverTimestamp() });
      tx.set(displayDocRef, { uid: user.uid, createdAt: serverTimestamp() });
      tx.set(reference, profile);
      tx.set(publicReference, {
        uid: user.uid,
        username: profile.username,
        usernameKey: profile.usernameKey,
        displayName: profile.displayName,
        bio: '',
        avatar: profile.avatar,
        banner: '',
        favoriteAnime: '',
        favoriteManhwa: '',
        profilePublic: true,
        libraryPublic: false,
        showActivity: true,
        updatedAt: now
      });
    });
    return { id: user.uid, ...profile };
  }

  const existing = snapshot.data();
  const hasReservations = Boolean(existing.usernameKey && existing.displayNameKey && publicSnap?.exists());
  if (!hasReservations) {
    const names = await pickAvailableNames(
      existing.username || preferredName || user.displayName || user.email?.split('@')[0] || 'reader',
      existing.displayName || existing.username || user.displayName || 'Reader',
      user.uid
    );
    const now = new Date().toISOString();
    const migrated = {
      username: existing.usernameKey ? existing.username : names.username,
      usernameKey: existing.usernameKey || names.usernameKey,
      displayName: existing.displayNameKey ? existing.displayName : names.displayName,
      displayNameKey: existing.displayNameKey || names.displayNameKey,
      email: existing.email || user.email || '',
      bio: String(existing.bio || '').slice(0, 500),
      avatar: String(existing.avatar || user.photoURL || '').slice(0, 1500),
      banner: String(existing.banner || '').slice(0, 2000),
      favoriteAnime: String(existing.favoriteAnime || '').slice(0, 200),
      favoriteManhwa: String(existing.favoriteManhwa || '').slice(0, 200),
      profilePublic: existing.profilePublic !== false,
      libraryPublic: existing.libraryPublic === true,
      showActivity: existing.showActivity !== false,
      updatedAt: now
    };
    await runTransaction(db, async tx => {
      const nameDocRef = doc(db, 'usernames', migrated.usernameKey);
      const displayDocRef = doc(db, 'displayNames', migrated.displayNameKey);
      const [nameRes, displayRes] = await Promise.all([tx.get(nameDocRef), tx.get(displayDocRef)]);
      if (!nameRes.exists()) tx.set(nameDocRef, { uid: user.uid, createdAt: serverTimestamp() });
      if (!displayRes.exists()) tx.set(displayDocRef, { uid: user.uid, createdAt: serverTimestamp() });
      tx.set(reference, migrated, { merge: true });
      tx.set(publicReference, {
        uid: user.uid,
        username: migrated.username,
        usernameKey: migrated.usernameKey,
        displayName: migrated.displayName,
        bio: migrated.bio,
        avatar: migrated.avatar,
        banner: migrated.banner,
        favoriteAnime: migrated.favoriteAnime,
        favoriteManhwa: migrated.favoriteManhwa,
        profilePublic: migrated.profilePublic,
        libraryPublic: migrated.libraryPublic,
        showActivity: migrated.showActivity,
        updatedAt: now
      }, { merge: true });
    });
    return { id: user.uid, ...existing, ...migrated };
  }

  return {
    id: user.uid,
    ...existing,
    username: String(existing.username || 'Reader').slice(0, 24),
    displayName: String(existing.displayName || existing.username || 'Reader').slice(0, 48),
    email: existing.email || user.email || '',
    bio: String(existing.bio || '').slice(0, 500),
    avatar: String(existing.avatar || '').slice(0, 1500),
    banner: String(existing.banner || '').slice(0, 2000),
    favoriteAnime: existing.favoriteAnime || '',
    favoriteManhwa: existing.favoriteManhwa || '',
    profilePublic: existing.profilePublic !== false,
    libraryPublic: existing.libraryPublic === true,
    showActivity: existing.showActivity !== false
  };
}

async function getSignedInUser() {
  requireFirebase();
  if (auth.currentUser) return auth.currentUser;
  return new Promise(resolve => {
    const unsubscribe = onAuthStateChanged(auth, user => {
      unsubscribe();
      resolve(user);
    }, () => resolve(null));
  });
}

async function signedInProfile() {
  const user = await getSignedInUser();
  if (!user) {
    const error = new Error('Sign in to continue.');
    error.code = 'auth/unauthenticated';
    throw error;
  }
  return { user, profile: await ensureProfile(user) };
}

function parseBody(options) {
  if (!options.body) return {};
  return typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
}

async function callFunction(name, payload = {}) {
  if (!functions || !httpsCallable) {
    const error = new Error('Community and administration actions need deployed Firebase Cloud Functions. See the deployment steps in README.');
    error.code = 'functions/not-found';
    throw error;
  }
  const result = await httpsCallable(functions, name)(payload);
  return result.data;
}

function isFunctionsUnavailable(error) {
  return ['functions/not-found', 'functions/unavailable', 'functions/unimplemented'].includes(error?.code)
    || String(error?.message || '').includes('deployed Firebase Cloud Functions');
}

export function normalizeEntry(input) {
  const entry = {};
  for (const field of ENTRY_FIELDS) {
    if (field in input) entry[field] = input[field];
  }
  for (const field of ['alt_titles', 'genres', 'tags']) {
    if (field in entry) entry[field] = Array.isArray(entry[field]) ? entry[field].map(s => String(s).trim()).filter(Boolean) : [];
  }
  for (const field of ['favorite', 'notes_spoiler', 'review_spoiler']) {
    if (field in entry) entry[field] = Boolean(entry[field]);
  }
  if ('rating' in entry) {
    if (entry.rating === '' || entry.rating == null) entry.rating = null;
    else {
      const rating = Number(entry.rating);
      if (!Number.isFinite(rating) || rating < 0 || rating > 10) {
        throw new Error('Rating must be between 0 and 10.');
      }
      entry.rating = Math.round(rating * 10) / 10;
    }
  }
  if ('progress' in entry) {
    if (entry.progress === '' || entry.progress == null) entry.progress = 0;
    else {
      const p = Number(entry.progress);
      if (!Number.isFinite(p) || p < 0) throw new Error('Progress must be zero or higher.');
      entry.progress = Math.floor(p);
    }
  }
  if ('total' in entry) {
    if (entry.total === '' || entry.total == null) entry.total = null;
    else {
      const t = Number(entry.total);
      if (!Number.isFinite(t) || t < 0) throw new Error('Total episodes or chapters must be zero or higher.');
      entry.total = Math.floor(t);
    }
  }
  const nextProgress = entry.progress;
  const nextTotal = entry.total;
  if (nextProgress != null && nextTotal != null && nextProgress > nextTotal) {
    const unit = entry.media === 'manhwa' ? 'chapters' : 'episodes';
    throw new Error(`Read or watched ${unit} (${nextProgress}) cannot exceed the known total (${nextTotal}).`);
  }
  if ('year' in entry) {
    if (entry.year === '' || entry.year == null) entry.year = null;
    else {
      const y = Number(entry.year);
      if (!Number.isInteger(y) || y < 1800 || y > 2200) throw new Error('Release year must be between 1800 and 2200.');
      entry.year = y;
    }
  }
  if ('title' in entry) entry.title = String(entry.title || '').trim().slice(0, 200);
  if ('creator' in entry) entry.creator = String(entry.creator || '').trim().slice(0, 500);
  if ('publishers' in entry) entry.publishers = String(entry.publishers || '').trim().slice(0, 500);
  if ('release_status' in entry) entry.release_status = String(entry.release_status || '').trim().slice(0, 60);
  if ('source_name' in entry) entry.source_name = String(entry.source_name || '').trim().slice(0, 60);
  if ('source_url' in entry) entry.source_url = String(entry.source_url || '').trim().slice(0, 2000);
  if ('reading_url' in entry) {
    const readingUrl = String(entry.reading_url || '').trim();
    if (readingUrl) {
      try { if (!['http:', 'https:'].includes(new URL(readingUrl).protocol)) throw new Error(); }
      catch { throw new Error('Enter a valid reading link starting with http:// or https://.'); }
    }
    entry.reading_url = readingUrl;
  }
  return entry;
}

function safePublicEntryClient(entry) {
  return {
    title: entry.title || '',
    media: entry.media || 'anime',
    status: entry.status || 'planning',
    cover: entry.cover || '',
    description: entry.description || '',
    year: entry.year ?? null,
    creator: entry.creator || '',
    publishers: entry.publishers || '',
    release_status: entry.release_status || '',
    genres: Array.isArray(entry.genres) ? entry.genres : [],
    rating: entry.rating ?? null,
    progress: entry.progress || 0,
    total: entry.total ?? null,
    favorite: entry.favorite === true,
    review: entry.review || '',
    review_spoiler: entry.review_spoiler === true,
    external_id: entry.external_id || '',
    updated_at: entry.updated_at || new Date().toISOString()
  };
}

function computeReaderSummaryClient(entries) {
  const animeCompleted = entries.filter(e => e.media === 'anime' && e.status === 'completed').length;
  const manhwaCompleted = entries.filter(e => e.media === 'manhwa' && e.status === 'completed').length;
  const chaptersRead = entries.filter(e => e.media === 'manhwa').reduce((sum, e) => sum + (Number(e.progress) || 0), 0);
  const episodesWatched = entries.filter(e => e.media === 'anime').reduce((sum, e) => sum + (Number(e.progress) || 0), 0);
  const genreCounts = {};
  for (const e of entries) {
    const weight = (e.favorite ? 2 : 1) + (Number(e.rating) >= 8 ? 1 : 0);
    for (const g of (Array.isArray(e.genres) ? e.genres : [])) {
      genreCounts[g] = (genreCounts[g] || 0) + weight;
    }
  }
  const favoriteGenres = Object.entries(genreCounts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([g]) => g);
  const topRated = entries
    .filter(e => e.rating != null)
    .sort((a, b) => Number(b.rating) - Number(a.rating))
    .slice(0, 3)
    .map(e => ({ title: e.title || '', media: e.media || 'anime', rating: Number(e.rating), cover: e.cover || '' }));
  return {
    stats: { animeCompleted, manhwaCompleted, chaptersRead, episodesWatched, totalCompleted: animeCompleted + manhwaCompleted },
    favoriteGenres,
    topRated
  };
}

async function syncPublicLibraryClient(uid, libraryPublic) {
  const entriesSnap = await getDocs(collection(db, 'users', uid, 'entries'));
  const entries = entriesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const summary = computeReaderSummaryClient(entries);
  await setDoc(doc(db, 'publicProfiles', uid), {
    ...summary,
    updatedAt: new Date().toISOString()
  }, { merge: true }).catch(() => {});

  const publicEntriesRef = collection(db, 'publicLibrary', uid, 'entries');
  if (!libraryPublic) {
    const existingPublic = await getDocs(publicEntriesRef).catch(() => null);
    if (existingPublic) await Promise.all(existingPublic.docs.map(d => deleteDoc(d.ref).catch(() => {})));
    return;
  }
  await Promise.all(entries.map(entry => setDoc(doc(publicEntriesRef, entry.id), safePublicEntryClient(entry)).catch(() => {})));
}

async function reserveAndSaveProfileClient(user, input) {
  const username = clean(input.username, 24);
  const displayName = clean(input.displayName, 48) || username;
  if (!USERNAME_REGEX.test(username)) {
    throw new Error('Choose a valid username (3–24 letters, numbers, underscores, or hyphens).');
  }
  if (displayName.length < 2 || /[\u0000-\u001f]/.test(displayName)) {
    throw new Error('Display name must contain 2–48 readable characters.');
  }
  const usernameKey = username.toLowerCase();
  const displayNameKey = displayName.normalize('NFKC').toLowerCase();
  if (RESERVED_NAMES.has(usernameKey) || RESERVED_NAMES.has(displayNameKey)) {
    throw new Error('That username or display name is reserved. Choose another.');
  }

  const avatar = clean(input.avatar, 1500);
  const banner = clean(input.banner, 2000);
  for (const [label, urlValue] of [['Profile image URL', avatar], ['Profile banner URL', banner]]) {
    if (urlValue) {
      try { if (!['http:', 'https:'].includes(new URL(urlValue).protocol)) throw new Error(); }
      catch { throw new Error(`${label} must start with http:// or https://.`); }
    }
  }

  const values = {
    displayName,
    bio: clean(input.bio, 500),
    avatar,
    banner,
    favoriteAnime: clean(input.favoriteAnime, 200),
    favoriteManhwa: clean(input.favoriteManhwa, 200),
    profilePublic: input.profilePublic !== false,
    libraryPublic: input.libraryPublic === true,
    showActivity: input.showActivity !== false,
    updatedAt: new Date().toISOString()
  };

  for (const [media, title] of [['anime', values.favoriteAnime], ['manhwa', values.favoriteManhwa]]) {
    if (!title) continue;
    const match = await getDocs(query(collection(db, 'users', user.uid, 'entries'), where('media', '==', media), where('title', '==', title), limit(1)));
    if (match.empty) throw new Error(`Favorite ${media} must be selected from your library.`);
  }

  const userDocRef = profileRef(user);
  const publicDocRef = doc(db, 'publicProfiles', user.uid);
  const nameDocRef = doc(db, 'usernames', usernameKey);
  const displayDocRef = doc(db, 'displayNames', displayNameKey);

  await runTransaction(db, async tx => {
    const [nameSnap, displaySnap, oldProfileSnap] = await Promise.all([
      tx.get(nameDocRef),
      tx.get(displayDocRef),
      tx.get(userDocRef)
    ]);
    if (nameSnap.exists() && nameSnap.data().uid !== user.uid) {
      throw new Error('That username is already taken.');
    }
    if (displaySnap.exists() && displaySnap.data().uid !== user.uid) {
      throw new Error('That display name is already taken.');
    }
    const oldNameKey = oldProfileSnap.data()?.usernameKey;
    const oldDisplayKey = oldProfileSnap.data()?.displayNameKey;
    if (oldNameKey && oldNameKey !== usernameKey) {
      const oldNameRef = doc(db, 'usernames', oldNameKey);
      const oldNameSnap = await tx.get(oldNameRef);
      if (oldNameSnap.exists() && oldNameSnap.data().uid === user.uid) tx.delete(oldNameRef);
    }
    if (oldDisplayKey && oldDisplayKey !== displayNameKey) {
      const oldDispRef = doc(db, 'displayNames', oldDisplayKey);
      const oldDispSnap = await tx.get(oldDispRef);
      if (oldDispSnap.exists() && oldDispSnap.data().uid === user.uid) tx.delete(oldDispRef);
    }
    if (!nameSnap.exists()) tx.set(nameDocRef, { uid: user.uid, createdAt: serverTimestamp() });
    if (!displaySnap.exists()) tx.set(displayDocRef, { uid: user.uid, createdAt: serverTimestamp() });

    tx.set(userDocRef, {
      username, usernameKey, displayName, displayNameKey,
      email: user.email || oldProfileSnap.data()?.email || '',
      ...values
    }, { merge: true });

    tx.set(publicDocRef, {
      uid: user.uid,
      username,
      usernameKey,
      ...values
    }, { merge: true });
  });

  await updateProfile(user, { displayName }).catch(() => {});
  await syncPublicLibraryClient(user.uid, values.libraryPublic);
  return { id: user.uid, username, usernameKey, displayNameKey, email: user.email || '', ...values };
}

async function optimizeImageFile(file, maxDimension = 512) {
  const validTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  if (!validTypes.includes(file.type)) {
    throw new Error('Choose a PNG, JPEG, WebP, or GIF image.');
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('Image must be 8 MB or smaller before upload.');
  }
  if (file.type === 'image/gif') {
    if (file.size > 2 * 1024 * 1024) throw new Error('GIF images must be 2 MB or smaller.');
    return { blob: file, contentType: file.type, ext: 'gif' };
  }
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.86))
      || await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (blob && blob.size <= 2 * 1024 * 1024) {
      return { blob, contentType: blob.type, ext: blob.type === 'image/webp' ? 'webp' : 'jpg' };
    }
  } catch { /* Fallback to direct upload if canvas conversion isn't supported. */ }
  if (file.size > 2 * 1024 * 1024) throw new Error('Compressed image exceeds 2 MB. Choose a smaller image.');
  return { blob: file, contentType: file.type, ext: file.type.split('/')[1] || 'png' };
}

export async function uploadUserImage(file, folder = 'avatars') {
  if (localBackend) throw new Error('Image upload to Firebase Storage is only available when Firebase is configured.');
  requireFirebase();
  const user = await getSignedInUser();
  if (!user) throw new Error('Sign in before uploading an image.');
  if (!storage || !storageRef || !uploadBytes || !getDownloadURL) {
    throw new Error('Firebase Storage SDK failed to load. Refresh and try again.');
  }
  const maxDim = folder === 'covers' ? 720 : 512;
  const { blob, contentType, ext } = await optimizeImageFile(file, maxDim);
  const path = `${folder}/${user.uid}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const fileRef = storageRef(storage, path);
  await uploadBytes(fileRef, blob, { contentType, cacheControl: 'public,max-age=31536000' });
  const url = await getDownloadURL(fileRef);
  return { url, path };
}

export async function deleteUploadedImageByUrl(url) {
  if (!storage || !storageRef || !deleteObject || !url) return;
  try {
    if (!url.includes('firebasestorage.googleapis.com')) return;
    await deleteObject(storageRef(storage, url));
  } catch { /* Ignore if already deleted or external URL. */ }
}

async function libraryRequest(path, method, body, user) {
  const entriesRef = collection(db, 'users', user.uid, 'entries');
  const match = /^\/api\/library(?:\/([^/]+))?$/.exec(path);
  if (!match) return null;
  const entryId = match[1];

  if (!entryId && method === 'GET') {
    const snapshot = await getDocs(entriesRef);
    const entries = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    entries.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
    return { entries };
  }

  if (!entryId && method === 'POST') {
    const entry = {
      media: 'anime', status: 'planning', cover: '', description: '', alt_titles: [],
      year: null, creator: '', publishers: '', release_status: '', genres: [], tags: [],
      rating: null, progress: 0, total: null, started: '', completed: '', notes: '',
      notes_spoiler: false, review: '', review_spoiler: false, favorite: false,
      external_id: '', source_name: '', source_url: '', reading_url: '',
      ...normalizeEntry(body)
    };
    if (!entry.title) throw new Error('A title is required.');
    entry.normalized = normalizeTitleKey(entry.title);
    const duplicate = await getDocs(query(entriesRef, where('normalized', '==', entry.normalized)));
    if (!duplicate.empty) throw new Error('That title is already in your library.');
    const now = new Date().toISOString();
    const created = await addDoc(entriesRef, {
      ...entry,
      created_at: now,
      updated_at: now
    });
    const publicProfile = await getDoc(doc(db, 'publicProfiles', user.uid)).catch(() => null);
    if (publicProfile?.data()?.libraryPublic === true) {
      await setDoc(doc(db, 'publicLibrary', user.uid, 'entries', created.id), safePublicEntryClient({ ...entry, updated_at: now })).catch(() => {});
      syncPublicLibraryClient(user.uid, true).catch(() => {});
    }
    return { entry: { id: created.id, ...entry, created_at: now, updated_at: now } };
  }

  if (!entryId) return null;
  const reference = doc(entriesRef, entryId);
  const existing = await getDoc(reference);
  if (!existing.exists()) throw new Error('Title not found.');
  if (method === 'GET') return { entry: { id: existing.id, ...existing.data() } };
  if (method === 'DELETE') {
    const collectionsSnapshot = await getDocs(collection(db, 'users', user.uid, 'collections'));
    const affectedCollections = collectionsSnapshot.docs.filter(item => (item.data().entry_ids || []).includes(entryId));
    await Promise.all(affectedCollections.map(item => updateDoc(item.ref, {
      entry_ids: item.data().entry_ids.filter(id => id !== entryId)
    })));
    await deleteDoc(reference);
    await deleteDoc(doc(db, 'publicLibrary', user.uid, 'entries', entryId)).catch(() => {});
    const publicProfile = await getDoc(doc(db, 'publicProfiles', user.uid)).catch(() => null);
    if (publicProfile?.data()?.libraryPublic === true) syncPublicLibraryClient(user.uid, true).catch(() => {});
    return { ok: true };
  }
  if (method === 'PATCH') {
    const patch = normalizeEntry(body);
    if (!Object.keys(patch).length) return { entry: { id: existing.id, ...existing.data() } };
    const merged = { ...existing.data(), ...patch };
    if (merged.progress < 0 || (merged.total != null && merged.total < 0)) throw new Error('Progress and totals must be zero or higher.');
    if (merged.total != null && merged.progress > merged.total) {
      throw new Error(`${merged.media === 'manhwa' ? 'Read chapters' : 'Watched episodes'} (${merged.progress}) cannot exceed the known total (${merged.total}).`);
    }
    if (patch.title) {
      patch.normalized = normalizeTitleKey(patch.title);
      const duplicate = await getDocs(query(entriesRef, where('normalized', '==', patch.normalized)));
      if (duplicate.docs.some(item => item.id !== entryId)) throw new Error('That title is already in your library.');
    }
    patch.updated_at = new Date().toISOString();
    await updateDoc(reference, patch);
    const updatedEntry = { id: existing.id, ...existing.data(), ...patch };
    const publicProfile = await getDoc(doc(db, 'publicProfiles', user.uid)).catch(() => null);
    if (publicProfile?.data()?.libraryPublic === true) {
      await setDoc(doc(db, 'publicLibrary', user.uid, 'entries', entryId), safePublicEntryClient(updatedEntry)).catch(() => {});
      syncPublicLibraryClient(user.uid, true).catch(() => {});
    }
    return { entry: updatedEntry };
  }
  return null;
}

async function collectionsRequest(path, method, body, user) {
  const collectionsRef = collection(db, 'users', user.uid, 'collections');
  const match = /^\/api\/collections(?:\/([^/]+))?$/.exec(path);
  if (!match) return null;
  const collectionId = match[1];

  if (!collectionId && method === 'GET') {
    const snapshot = await getDocs(collectionsRef);
    const collections = snapshot.docs.map(item => ({ id: item.id, entry_ids: [], ...item.data() }));
    collections.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    return { collections };
  }
  if (!collectionId && method === 'POST') {
    const name = String(body.name || '').trim().slice(0, 80);
    if (!name) throw new Error('Give the collection a name.');
    const data = { name, entry_ids: [], created_at: new Date().toISOString() };
    const created = await addDoc(collectionsRef, data);
    return { id: created.id, ...data };
  }

  if (!collectionId) return null;
  const reference = doc(collectionsRef, collectionId);
  const existing = await getDoc(reference);
  if (!existing.exists()) throw new Error('Collection not found.');
  if (method === 'DELETE') {
    await deleteDoc(reference);
    return { ok: true };
  }
  if (method === 'PATCH') {
    const patch = {};
    if (body.name !== undefined) patch.name = String(body.name).trim().slice(0, 80);
    if (Array.isArray(body.entry_ids)) patch.entry_ids = [...new Set(body.entry_ids.map(String))];
    if (Object.keys(patch).length) await updateDoc(reference, patch);
    return { ok: true };
  }
  return null;
}

async function messagesRequest(path, method, body, user) {
  const url = new URL(path, window.location.href);
  const route = url.pathname;
  const match = /^\/api\/messages\/conversations(?:\/([^/]+))?$/.exec(route);
  if (!match) return null;
  const conversationId = match[1];
  const conversations = collection(db, 'conversations');
  if (!conversationId && method === 'GET') {
    const snapshot = await getDocs(query(conversations, where('participants', 'array-contains', user.uid), limit(60)));
    const items = await Promise.all(snapshot.docs.map(async item => {
      const conversation = cleanDoc(item);
      const otherId = conversation.participants.find(uid => uid !== user.uid);
      const profile = await getDoc(doc(db, 'publicProfiles', otherId)).catch(() => null);
      return { ...conversation, otherProfile: profile?.exists() ? { uid: profile.id, ...profile.data() } : { uid: otherId, username: 'Reader', displayName: 'Reader' } };
    }));
    items.sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
    return { conversations: items };
  }
  if (!conversationId && method === 'POST') {
    const targetId = String(body.targetId || '').trim();
    if (!targetId || targetId === user.uid) throw new Error('Choose another reader to message.');
    const target = await getDoc(doc(db, 'publicProfiles', targetId));
    if (!target.exists() || target.data().profilePublic !== true) throw new Error('That public profile is unavailable.');
    const blockedByMe = await getDoc(doc(db, 'users', user.uid, 'blocked', targetId));
    if (blockedByMe.exists()) throw new Error('Unblock this reader before starting a conversation.');
    const id = [user.uid, targetId].sort().join('_');
    const reference = doc(conversations, id);
    try {
      await runTransaction(db, async transaction => {
        const existing = await transaction.get(reference);
        if (!existing.exists()) transaction.set(reference, {
          participants: [user.uid, targetId].sort(),
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
          lastMessage: '', lastSenderId: '', lastReadAt: { [user.uid]: serverTimestamp() }
        });
      });
    } catch (error) {
      if (error.code === 'permission-denied') throw new Error('Messaging is unavailable with this reader.');
      throw error;
    }
    return { conversation: { id, participants: [user.uid, targetId].sort(), otherProfile: { uid: targetId, ...target.data() } } };
  }
  if (!conversationId) return null;
  const reference = doc(conversations, conversationId);
  const existing = await getDoc(reference);
  if (!existing.exists() || !existing.data().participants?.includes(user.uid)) throw new Error('Conversation not found.');
  if (method === 'GET') {
    const otherId = existing.data().participants.find(uid => uid !== user.uid);
    const [profileResult, messages] = await Promise.all([
      getDoc(doc(db, 'publicProfiles', otherId)).catch(() => null),
      getDocs(query(collection(reference, 'messages'), orderBy('createdAt', 'asc'), limit(200)))
    ]);
    return { conversation: { id: existing.id, ...existing.data(), otherProfile: profileResult?.exists() ? { uid: profileResult.id, ...profileResult.data() } : { uid: otherId, username: 'Reader', displayName: 'Reader' } }, messages: messages.docs.map(cleanDoc) };
  }
  if (method === 'POST') {
    const text = String(body.text || '').trim();
    if (!text || text.length > 4000) throw new Error('Write a message of 1–4,000 characters.');
    const otherId = existing.data().participants.find(uid => uid !== user.uid);
    const senderBlock = doc(db, 'users', user.uid, 'blocked', otherId);
    const messageRef = doc(collection(reference, 'messages'));
    try {
      await runTransaction(db, async transaction => {
        const [current, blockedBySender] = await Promise.all([transaction.get(reference), transaction.get(senderBlock)]);
        if (!current.exists() || !current.data().participants?.includes(user.uid)) throw new Error('Conversation not found.');
        if (blockedBySender.exists()) throw new Error('You blocked this reader. Unblock them to send messages.');
        const lastReadAt = current.data().lastReadAt || {};
        transaction.set(messageRef, { senderId: user.uid, text, createdAt: serverTimestamp() });
        transaction.update(reference, {
          lastMessage: text.slice(0, 240), lastSenderId: user.uid,
          updatedAt: serverTimestamp(), lastReadAt: { ...lastReadAt, [user.uid]: serverTimestamp() }
        });
      });
    } catch (error) {
      if (error.code === 'permission-denied') throw new Error('Messaging is unavailable for this reader.');
      throw error;
    }
    return { ok: true, id: messageRef.id };
  }
  if (method === 'PATCH' && body.read === true) {
    await updateDoc(reference, { [`lastReadAt.${user.uid}`]: serverTimestamp() });
    return { ok: true };
  }
  return null;
}

export function watchConversationMessages(conversationId, callback) {
  const messages = collection(db, 'conversations', conversationId, 'messages');
  return onSnapshot(query(messages, orderBy('createdAt', 'asc'), limit(200)), snapshot => {
    callback(snapshot.docs.map(cleanDoc), null);
  }, error => callback(null, error));
}

export function watchConversations(uid, callback) {
  const conversations = collection(db, 'conversations');
  return onSnapshot(query(conversations, where('participants', 'array-contains', uid), limit(60)), async snapshot => {
    const rawItems = snapshot.docs.map(cleanDoc).sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
    const items = await Promise.all(rawItems.map(async item => {
      const otherId = item.participants?.find(p => p !== uid);
      if (!otherId) return item;
      const profile = await getDoc(doc(db, 'publicProfiles', otherId)).catch(() => null);
      return {
        ...item,
        otherProfile: profile?.exists() ? { uid: profile.id, ...profile.data() } : { uid: otherId, username: 'Reader', displayName: 'Reader' }
      };
    }));
    callback(items, null);
  }, error => callback(null, error));
}

function cleanDoc(snapshot) {
  return { id: snapshot.id, ...snapshot.data() };
}

async function computeSparkManhwaRatings() {
  const profilesSnap = await getDocs(query(collection(db, 'publicProfiles'), where('libraryPublic', '==', true), limit(100)));
  const titles = new Map();
  let ratingCount = 0;
  let ratingSum = 0;
  await Promise.all(profilesSnap.docs.map(async profileDoc => {
    const entriesSnap = await getDocs(query(collection(db, 'publicLibrary', profileDoc.id, 'entries'), where('media', '==', 'manhwa'), limit(250))).catch(() => null);
    if (!entriesSnap) return;
    for (const snap of entriesSnap.docs) {
      const entry = snap.data();
      const score = Number(entry.rating);
      if (!Number.isFinite(score) || score < 0 || score > 10) continue;
      const norm = normalizeTitleKey(entry.title);
      const key = entry.external_id ? `ext-${clean(entry.external_id, 100)}` : `title-${norm}`;
      if (!key || key === 'title-') continue;
      const record = titles.get(key) || {
        id: key, external_id: clean(entry.external_id, 100), title: clean(entry.title, 200),
        cover: clean(entry.cover, 4000), genres: Array.isArray(entry.genres) ? entry.genres.slice(0, 20) : [],
        sum: 0, count: 0
      };
      record.sum += score;
      record.count += 1;
      titles.set(key, record);
      ratingSum += score;
      ratingCount += 1;
    }
  }));
  const priorMean = ratingCount ? ratingSum / ratingCount : 0;
  const minimumVotes = ratingCount >= 25 ? 5 : Math.max(2, Math.ceil(ratingCount / 5) || 2);
  const rankings = [...titles.values()].map(item => ({
    id: item.id, external_id: item.external_id, title: item.title, cover: item.cover, genres: item.genres,
    averageRating: item.sum / item.count, ratingCount: item.count,
    weightedRating: (item.count / (item.count + minimumVotes)) * (item.sum / item.count) + (minimumVotes / (item.count + minimumVotes)) * priorMean
  })).sort((a, b) => b.weightedRating - a.weightedRating || b.ratingCount - a.ratingCount).slice(0, 200);
  return { rankings, priorMean, minimumVotes, source: 'public-library' };
}

async function platformRequest(path, method, body, user) {
  const url = new URL(path, window.location.href);
  const route = url.pathname;
  const commentMatch = /^\/api\/community\/posts\/([^/]+)\/comments\/([^/]+)$/.exec(route);
  if (commentMatch) {
    const [, postId, commentId] = commentMatch;
    const ref = doc(db, 'posts', postId, 'comments', commentId);
    if (method === 'PATCH') {
      await updateDoc(ref, { text: clean(body.text, 3000), spoiler: body.spoiler === true, updatedAt: new Date().toISOString() });
      return { ok: true };
    }
    if (method === 'DELETE') {
      await deleteDoc(ref);
      return { ok: true };
    }
    return null;
  }

  const postMatch = /^\/api\/community\/posts(?:\/([^/]+))?$/.exec(route);
  if (postMatch) {
    const postId = postMatch[1];
    const postsRef = collection(db, 'posts');
    if (!postId && method === 'GET') {
      const category = url.searchParams.get('category') || 'all';
      const sort = url.searchParams.get('sort') || 'newest';
      let postsSnap;
      if (category && category !== 'all') {
        postsSnap = await getDocs(query(postsRef, where('category', '==', category), orderBy('createdAt', 'desc'), limit(120)))
          .catch(() => getDocs(query(postsRef, where('category', '==', category), limit(120))));
      } else {
        postsSnap = await getDocs(query(postsRef, orderBy('createdAt', 'desc'), limit(120)))
          .catch(() => getDocs(query(postsRef, limit(120))));
      }
      const blocked = await getDocs(query(collection(db, 'users', user.uid, 'blocked'), limit(200)));
      const blockedIds = new Set(blocked.docs.map(item => item.id));
      let posts = postsSnap.docs.map(cleanDoc).filter(item => !blockedIds.has(item.authorId));
      if (category && category !== 'all') posts = posts.filter(item => item.category === category);
      const trendingScore = item => {
        const ageHours = Math.max(0, (Date.now() - new Date(item.createdAt || Date.now()).getTime()) / 3600000);
        const engagement = (Number(item.likeCount || 0) * 2) + (Number(item.commentCount || 0) * 3) - Number(item.dislikeCount || 0);
        return engagement / Math.pow(ageHours + 2, 1.35);
      };
      posts.sort((a, b) => {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
        if (pinDiff) return pinDiff;
        if (sort === 'popular') return (b.likeCount || 0) - (a.likeCount || 0) || String(b.createdAt || '').localeCompare(a.createdAt || '');
        if (sort === 'trending') return trendingScore(b) - trendingScore(a) || String(b.createdAt || '').localeCompare(a.createdAt || '');
        return String(b.createdAt || '').localeCompare(a.createdAt || '');
      });
      return { posts };
    }
    if (!postId && method === 'POST') return callFunction('createPost', body);
    const reference = doc(db, 'posts', postId);
    if (method === 'GET') {
      const [snapshot, comments] = await Promise.all([
        getDoc(reference), getDocs(query(collection(db, 'posts', postId, 'comments'), limit(200)))
      ]);
      if (!snapshot.exists()) throw new Error('Discussion not found.');
      return { post: { id: snapshot.id, ...snapshot.data() }, comments: comments.docs.map(cleanDoc).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))) };
    }
    if (method === 'PATCH') {
      const patch = { title: clean(body.title, 180), body: clean(body.body, 8000), spoiler: body.spoiler === true, updatedAt: new Date().toISOString() };
      await updateDoc(reference, patch);
      return { ok: true };
    }
    if (method === 'DELETE') { await deleteDoc(reference); return { ok: true }; }
    return null;
  }

  if (route === '/api/community/comment' && method === 'POST') return callFunction('createComment', body);
  if (route === '/api/community/report' && method === 'POST') return callFunction('reportContent', body);
  if (route === '/api/metadata-report' && method === 'POST') {
    try {
      return await callFunction('reportContent', {
        contentType: 'metadata',
        contentId: clean(body.external_id || body.title, 128),
        reason: 'incorrect-metadata',
        detail: clean(`${body.issue || ''}: ${body.details || ''}`, 1000),
        title: clean(body.title, 200),
        sourceName: clean(body.source_name, 60)
      });
    } catch (error) {
      if (!isFunctionsUnavailable(error)) throw error;
      const created = await addDoc(collection(db, 'metadataReports'), {
        reporterId: user.uid,
        external_id: clean(body.external_id, 100),
        source_name: clean(body.source_name, 60),
        title: clean(body.title, 200),
        media: clean(body.media, 20),
        issue: clean(body.issue, 80),
        details: clean(body.details, 2000),
        status: 'pending',
        createdAt: new Date().toISOString()
      });
      return { id: created.id };
    }
  }
  if (route === '/api/community/react' && method === 'POST') return callFunction('reactToPost', body);
  if (route === '/api/social/follow' && method === 'POST') return callFunction('followUser', body);
  if (route === '/api/social/block' && method === 'POST') return callFunction('blockUser', body);

  const profileMatch = /^\/api\/profiles(?:\/([^/]+))?$/.exec(route);
  if (profileMatch) {
    if (method === 'GET' && profileMatch[1]) {
      const id = profileMatch[1] === 'me' ? user.uid : profileMatch[1];
      const own = id === user.uid;
      let snapshot;
      try { snapshot = await getDoc(doc(db, 'publicProfiles', id)); }
      catch (error) { if (!own) throw error; }
      if (!snapshot?.exists() && !own) throw new Error('Profile not found.');
      const result = snapshot?.exists() ? cleanDoc(snapshot) : { uid: id, ...(await ensureProfile(user)) };
      let library = [];
      if (own || result.libraryPublic) {
        const entries = own
          ? await getDocs(query(collection(db, 'users', id, 'entries'), limit(200)))
          : await getDocs(query(collection(db, 'publicLibrary', id, 'entries'), limit(200)));
        library = entries.docs.map(cleanDoc).map(item => ({
          id: item.id, title: item.title, media: item.media, status: item.status, cover: item.cover,
          description: item.description, year: item.year, creator: item.creator, genres: item.genres || [],
          rating: item.rating, progress: item.progress, total: item.total, favorite: item.favorite,
          review: item.review, review_spoiler: item.review_spoiler, updated_at: item.updated_at
        }));
      }
      return { profile: result, library };
    }
    if (method === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const snap = await getDocs(query(collection(db, 'publicProfiles'), where('profilePublic', '==', true), limit(100)));
      const profiles = snap.docs.map(cleanDoc).filter(item => item.profilePublic && item.uid !== user.uid && (!q || `${item.username} ${item.displayName} ${item.bio}`.toLowerCase().includes(q))).slice(0, 50);
      return { profiles };
    }
    if (method === 'PATCH') {
      try {
        return await callFunction('saveProfile', body);
      } catch (error) {
        if (!isFunctionsUnavailable(error)) throw error;
        return { profile: await reserveAndSaveProfileClient(user, body) };
      }
    }
  }

  if (route === '/api/social/following' && method === 'GET') {
    const target = url.searchParams.get('uid') || user.uid;
    const snap = await getDocs(query(collection(db, 'users', target, 'following'), limit(200)));
    const profiles = await Promise.all(snap.docs.map(item => getDoc(doc(db, 'publicProfiles', item.id))));
    return { profiles: profiles.filter(item => item.exists()).map(cleanDoc) };
  }
  if (route === '/api/social/followers' && method === 'GET') {
    const target = url.searchParams.get('uid') || user.uid;
    const snap = await getDocs(query(collection(db, 'users', target, 'followers'), limit(200)));
    const profiles = await Promise.all(snap.docs.map(item => getDoc(doc(db, 'publicProfiles', item.id))));
    return { profiles: profiles.filter(item => item.exists()).map(cleanDoc) };
  }
  if (route === '/api/social/notifications' && method === 'GET') {
    const snap = await getDocs(query(collection(db, 'users', user.uid, 'notifications'), limit(100)));
    return { notifications: snap.docs.map(cleanDoc).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))) };
  }
  if (route === '/api/social/activity' && method === 'GET') {
    const followingSnap = await getDocs(query(collection(db, 'users', user.uid, 'following'), limit(200)));
    const profiles = await Promise.all(followingSnap.docs.map(item => getDoc(doc(db, 'publicProfiles', item.id))));
    const visibleIds = followingSnap.docs.filter((item, index) => profiles[index].exists() && profiles[index].get('showActivity') === true).map(item => item.id);
    const activitySets = await Promise.all(visibleIds.map(id => getDocs(query(collection(db, 'activity'), where('uid', '==', id), limit(10)))));
    const activity = activitySets.flatMap(snap => snap.docs.map(cleanDoc)).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 40);
    return { activity };
  }
  const notificationMatch = /^\/api\/social\/notifications\/([^/]+)$/.exec(route);
  if (notificationMatch && method === 'PATCH') {
    await updateDoc(doc(db, 'users', user.uid, 'notifications', notificationMatch[1]), { read: body.read !== false });
    return { ok: true };
  }
  if (route === '/api/community/announcements' && method === 'GET') {
    const snap = await getDocs(query(collection(db, 'announcements'), limit(40)));
    return { announcements: snap.docs.map(cleanDoc).filter(item => item.active).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))) };
  }
  if (route === '/api/community/manhwa-ratings' && method === 'GET') {
    try {
      return await callFunction('getManhwaRatings');
    } catch (error) {
      if (!isFunctionsUnavailable(error)) throw error;
      return await computeSparkManhwaRatings();
    }
  }

  const adminRoute = /^\/api\/admin(?:\/([^/]+))?$/.exec(route);
  if (adminRoute) {
    if (method === 'GET' && adminRoute[1] === 'identity') {
      const token = await getIdTokenResult(user);
      return { admin: token.claims.admin === true, emailVerified: user.emailVerified === true, email: user.email || '' };
    }
    if (method === 'POST' && adminRoute[1] === 'initialize') {
      const result = await callFunction('initializeAdministrator');
      await user.getIdToken(true);
      return result;
    }
    if (method === 'POST') return callFunction('adminCommand', { action: body.action, target: body.target || '', payload: body.payload || {} });
    return null;
  }

  return null;
}

export async function signInWithGoogle() {
  requireFirebase();
  await setPersistence(auth, browserLocalPersistence);
  const result = await signInWithPopup(auth, new GoogleAuthProvider());
  await ensureProfile(result.user);
  return result.user;
}

export async function resetPassword(email) {
  if (localBackend) throw new Error('Password reset is available after Firebase Authentication is configured.');
  requireFirebase();
  if (!email?.trim()) throw new Error('Enter your email first, then request a reset link.');
  await sendPasswordResetEmail(auth, email.trim());
}

export async function api(url, options = {}) {
  try {
    if (localBackend) {
      const response = await fetch(url, {
        ...options,
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not complete that action.');
      return data;
    }
    requireFirebase();
    const method = (options.method || 'GET').toUpperCase();
    const body = parseBody(options);
    const parsedUrl = new URL(url, window.location.href);
    const path = parsedUrl.pathname;

    if (path === '/api/auth/signup' && method === 'POST') {
      const username = String(body.username || '').trim();
      const displayName = String(body.displayName || username).trim();
      if (!USERNAME_REGEX.test(username) || RESERVED_NAMES.has(username.toLowerCase())) {
        throw new Error('Choose a non-reserved username with 3–24 letters, numbers, underscores, or hyphens.');
      }
      if (displayName.length < 2 || displayName.length > 48 || RESERVED_NAMES.has(displayName.normalize('NFKC').toLowerCase())) {
        throw new Error('Choose a non-reserved display name of 2–48 characters.');
      }
      await setPersistence(auth, browserLocalPersistence);
      const credential = await createUserWithEmailAndPassword(auth, String(body.email || '').trim(), String(body.password || ''));
      try {
        await updateProfile(credential.user, { displayName: displayName.slice(0, 48) });
        try {
          await callFunction('claimUsername', { username, displayName });
        } catch (error) {
          if (!isFunctionsUnavailable(error)) throw error;
          await reserveAndSaveProfileClient(credential.user, { username, displayName });
        }
        await ensureProfile(credential.user, username);
      } catch (error) {
        await deleteUser(credential.user).catch(() => {});
        throw error;
      }
      return { ok: true };
    }
    if (path === '/api/auth/signin' && method === 'POST') {
      await setPersistence(auth, browserLocalPersistence);
      const identifier = String(body.email || '').trim();
      if (identifier.includes('@')) await signInWithEmailAndPassword(auth, identifier, String(body.password || ''));
      else {
        const result = await callFunction('usernameSignIn', { username: identifier, password: String(body.password || '') });
        await signInWithCustomToken(auth, result.token);
      }
      return { ok: true };
    }
    if (path === '/api/auth/signout' && method === 'POST') {
      await signOut(auth);
      return { ok: true };
    }
    if (path === '/api/search' && method === 'GET') {
      const q = parsedUrl.searchParams.get('q') || '';
      const media = parsedUrl.searchParams.get('media') || 'all';
      return await searchMetadata(q, { mediaFilter: media });
    }
    if (path === '/api/discover' && method === 'GET') {
      const media = parsedUrl.searchParams.get('media') === 'manhwa' ? 'manhwa' : 'anime';
      const genres = parsedUrl.searchParams.getAll('genre').slice(0, 3);
      const seedExternalId = parsedUrl.searchParams.get('seed') || '';
      return await discoverCatalog(media, { genres, seedExternalId });
    }

    const { user } = await signedInProfile();
    if (path === '/api/me' && method === 'GET') {
      const token = await getIdTokenResult(user);
      return { user: { ...await ensureProfile(user), admin: token.claims.admin === true } };
    }
    if (path === '/api/me' && method === 'PATCH') {
      const username = String(body.username || '').trim();
      if (!username) throw new Error('A username is required.');
      try {
        const updated = await callFunction('saveProfile', body);
        const profile = await ensureProfile(user);
        return { user: { ...profile, ...updated.profile, id: user.uid, email: user.email || '' } };
      } catch (error) {
        if (!isFunctionsUnavailable(error)) throw error;
        const saved = await reserveAndSaveProfileClient(user, body);
        return { user: saved };
      }
    }
    const platformResult = await platformRequest(url, method, body, user);
    if (platformResult) return platformResult;
    const messagesResult = await messagesRequest(url, method, body, user);
    if (messagesResult) return messagesResult;
    const libraryResult = await libraryRequest(path, method, body, user);
    if (libraryResult) return libraryResult;
    const collectionResult = await collectionsRequest(path, method, body, user);
    if (collectionResult) return collectionResult;
    throw new Error('That action is not available.');
  } catch (error) {
    throw new Error(friendlyAuthError(error));
  }
}

export async function waitForAuth() {
  if (localBackend) {
    const response = await fetch('/api/me');
    return response.ok ? { local: true } : null;
  }
  requireFirebase();
  if (auth.currentUser) return auth.currentUser;
  return new Promise(resolve => {
    const unsubscribe = onAuthStateChanged(auth, user => {
      unsubscribe();
      resolve(user);
    }, () => resolve(null));
  });
}

export const firebaseReady = (hasConfig && !sdkLoadError) || localBackend;
export const firebaseSetupError = sdkLoadError
  ? 'The Firebase SDK could not load. Check your connection and refresh the page.'
  : 'Firebase setup is needed before accounts can be used. See the README setup steps.';
export const usingLocalBackend = localBackend;
