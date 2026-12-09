import { firebaseConfig } from './firebase-config.js';

const REQUIRED_CONFIG = ['apiKey', 'authDomain', 'projectId', 'appId'];
const hasConfig = REQUIRED_CONFIG.every(key => Boolean(firebaseConfig[key]?.trim()));
const localBackend = !hasConfig && ['localhost', '127.0.0.1'].includes(window.location.hostname);
let appSdk = {}, authSdk = {}, firestoreSdk = {}, sdkLoadError = null;

if (hasConfig) {
  try {
    [appSdk, authSdk, firestoreSdk] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js')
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
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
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
  query,
  setDoc,
  updateDoc,
  where
} = firestoreSdk;

const app = hasConfig && !sdkLoadError ? initializeApp(firebaseConfig) : null;
const auth = app ? getAuth(app) : null;
const db = app ? getFirestore(app) : null;
const ENTRY_FIELDS = [
  'title', 'media', 'status', 'cover', 'description', 'alt_titles', 'year',
  'creator', 'genres', 'tags', 'rating', 'progress', 'total', 'started',
  'completed', 'notes', 'notes_spoiler', 'review', 'review_spoiler',
  'favorite', 'external_id'
];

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
    'permission-denied': 'Firebase denied this request. Check that the Firestore rules are published.'
  };
  return messages[error.code] || error.message || 'Firebase could not complete that action.';
}

function profileRef(user) {
  return doc(db, 'users', user.uid);
}

async function ensureProfile(user, preferredName = '') {
  const reference = profileRef(user);
  const snapshot = await getDoc(reference);
  if (!snapshot.exists()) {
    const username = preferredName.trim() || user.displayName || user.email?.split('@')[0] || 'Reader';
    const profile = {
      username: username.slice(0, 24),
      email: user.email || '',
      bio: '',
      avatar: user.photoURL || '',
      created_at: new Date().toISOString()
    };
    await setDoc(reference, profile);
    return { id: user.uid, ...profile };
  }
  return { id: user.uid, ...snapshot.data(), email: user.email || '' };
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

function normalizeEntry(input) {
  const entry = {};
  for (const field of ENTRY_FIELDS) {
    if (field in input) entry[field] = input[field];
  }
  for (const field of ['alt_titles', 'genres', 'tags']) {
    if (field in entry) entry[field] = Array.isArray(entry[field]) ? entry[field] : [];
  }
  for (const field of ['favorite', 'notes_spoiler', 'review_spoiler']) {
    if (field in entry) entry[field] = Boolean(entry[field]);
  }
  if ('rating' in entry) {
    const rating = Number(entry.rating);
    entry.rating = Number.isFinite(rating) ? Math.max(0, Math.min(10, Math.round(rating * 10) / 10)) : null;
  }
  if ('progress' in entry) entry.progress = Math.max(0, Number(entry.progress) || 0);
  if ('total' in entry) entry.total = entry.total === '' ? null : (Number(entry.total) || null);
  if ('year' in entry) entry.year = entry.year === '' || entry.year == null ? null : Number(entry.year);
  if ('title' in entry) entry.title = String(entry.title || '').trim().slice(0, 200);
  return entry;
}

async function searchAniList(search) {
  if (!search) return { results: [] };
  const response = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      query: `query ($search:String) { Page(perPage:12) { media(search:$search, sort:SEARCH_MATCH) { id title { romaji english native } description(asHtml:false) startDate { year } genres coverImage { extraLarge large } studios(isMain:true) { nodes { name } } staff(perPage:4,sort:RELEVANCE) { edges { role node { name { full } } } } chapters episodes format } } }`,
      variables: { search }
    })
  });
  if (!response.ok) throw new Error('AniList search is unavailable. You can add the title manually.');
  const payload = await response.json();
  return {
    results: (payload.data?.Page?.media || []).map(item => ({
      id: item.id,
      title: item.title?.english || item.title?.romaji || item.title?.native || 'Untitled',
      alt_titles: [item.title?.romaji, item.title?.native].filter(Boolean),
      media: ['MANGA', 'ONE_SHOT', 'NOVEL'].includes(item.format) ? 'manhwa' : 'anime',
      description: (item.description || '').replace(/<[^>]*>/g, ' '),
      year: item.startDate?.year || null,
      cover: item.coverImage?.extraLarge || item.coverImage?.large || '',
      genres: item.genres || [],
      creator: item.studios?.nodes?.map(studio => studio.name).join(', ') || item.staff?.edges?.slice(0, 2).map(edge => edge.node.name.full).join(', ') || '',
      total: item.episodes || item.chapters || null,
      external_id: String(item.id)
    }))
  };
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
      year: null, creator: '', genres: [], tags: [], rating: null, progress: 0,
      total: null, started: '', completed: '', notes: '', notes_spoiler: false,
      review: '', review_spoiler: false, favorite: false, external_id: '',
      ...normalizeEntry(body)
    };
    if (!entry.title) throw new Error('A title is required.');
    entry.normalized = entry.title.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const duplicate = await getDocs(query(entriesRef, where('normalized', '==', entry.normalized)));
    if (!duplicate.empty) throw new Error('That title is already in your library.');
    const now = new Date().toISOString();
    const created = await addDoc(entriesRef, {
      ...entry,
      created_at: now,
      updated_at: now
    });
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
    return { ok: true };
  }
  if (method === 'PATCH') {
    const patch = normalizeEntry(body);
    if (!Object.keys(patch).length) return { entry: { id: existing.id, ...existing.data() } };
    if (patch.title) {
      patch.normalized = patch.title.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      const duplicate = await getDocs(query(entriesRef, where('normalized', '==', patch.normalized)));
      if (duplicate.docs.some(item => item.id !== entryId)) throw new Error('That title is already in your library.');
    }
    patch.updated_at = new Date().toISOString();
    await updateDoc(reference, patch);
    return { entry: { id: existing.id, ...existing.data(), ...patch } };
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
    if (Array.isArray(body.entry_ids)) patch.entry_ids = body.entry_ids.map(String);
    if (Object.keys(patch).length) await updateDoc(reference, patch);
    return { ok: true };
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
    const path = new URL(url, window.location.href).pathname;

    if (path === '/api/auth/signup' && method === 'POST') {
      const username = String(body.username || '').trim();
      if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) throw new Error('Choose a username with 3–24 letters, numbers, underscores, or hyphens.');
      await setPersistence(auth, browserLocalPersistence);
      const credential = await createUserWithEmailAndPassword(auth, String(body.email || '').trim(), String(body.password || ''));
      await updateProfile(credential.user, { displayName: username });
      await ensureProfile(credential.user, username);
      return { ok: true };
    }
    if (path === '/api/auth/signin' && method === 'POST') {
      await setPersistence(auth, browserLocalPersistence);
      await signInWithEmailAndPassword(auth, String(body.email || '').trim(), String(body.password || ''));
      return { ok: true };
    }
    if (path === '/api/auth/signout' && method === 'POST') {
      await signOut(auth);
      return { ok: true };
    }
    if (path === '/api/search' && method === 'GET') {
      return await searchAniList(new URL(url, window.location.href).searchParams.get('q') || '');
    }

    const { user } = await signedInProfile();
    if (path === '/api/me' && method === 'GET') return { user: await ensureProfile(user) };
    if (path === '/api/me' && method === 'PATCH') {
      const profile = {
        username: String(body.username || '').trim().slice(0, 24),
        bio: String(body.bio || '').slice(0, 400),
        avatar: String(body.avatar || '').slice(0, 1000)
      };
      if (!profile.username) throw new Error('A username is required.');
      await setDoc(profileRef(user), profile, { merge: true });
      return { user: { id: user.uid, email: user.email || '', ...profile } };
    }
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
