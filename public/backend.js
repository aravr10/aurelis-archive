import { firebaseConfig } from './firebase-config.js';

const REQUIRED_CONFIG = ['apiKey', 'authDomain', 'projectId', 'appId'];
const hasConfig = REQUIRED_CONFIG.every(key => Boolean(firebaseConfig[key]?.trim()));
const localBackend = !hasConfig && ['localhost', '127.0.0.1'].includes(window.location.hostname);
let appSdk = {}, authSdk = {}, firestoreSdk = {}, functionsSdk = {}, sdkLoadError = null;

if (hasConfig) {
  try {
    [appSdk, authSdk, firestoreSdk] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js')
    ]);
    functionsSdk = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js').catch(() => ({}));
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

const app = hasConfig && !sdkLoadError ? initializeApp(firebaseConfig) : null;
const auth = app ? getAuth(app) : null;
const db = app ? getFirestore(app) : null;
const functions = app && getFunctions ? getFunctions(app, 'northamerica-northeast2') : null;
const ENTRY_FIELDS = [
  'title', 'media', 'status', 'cover', 'description', 'alt_titles', 'year',
  'creator', 'genres', 'tags', 'rating', 'progress', 'total', 'started',
  'completed', 'notes', 'notes_spoiler', 'review', 'review_spoiler',
  'favorite', 'external_id', 'reading_url'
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
      username: username.slice(0, 24), email: user.email || '', bio: '',
      avatar: String(user.photoURL || '').slice(0, 1000), created_at: new Date().toISOString()
    };
    await setDoc(reference, profile);
    return {
      id: user.uid, ...profile, displayName: (user.displayName || username).slice(0, 48),
      banner: '', favoriteAnime: '', favoriteManhwa: '',
      profilePublic: true, libraryPublic: false, showActivity: true
    };
  }
  const existing = snapshot.data();
  const coreProfile = {
    username: String(existing.username || user.displayName || user.email?.split('@')[0] || 'Reader').slice(0, 24),
    email: user.email || existing.email || '',
    bio: String(existing.bio || '').slice(0, 400),
    avatar: String(existing.avatar || user.photoURL || '').slice(0, 1000)
  };
  await setDoc(reference, coreProfile, { merge: true });
  return {
    id: user.uid, ...existing, ...coreProfile,
    displayName: existing.displayName || user.displayName || coreProfile.username,
    banner: existing.banner || '', favoriteAnime: existing.favoriteAnime || '', favoriteManhwa: existing.favoriteManhwa || '',
    profilePublic: existing.profilePublic !== false, libraryPublic: existing.libraryPublic === true,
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
  const nextProgress = entry.progress;
  const nextTotal = entry.total;
  if (nextProgress != null && (!Number.isFinite(nextProgress) || nextProgress < 0)) throw new Error('Progress must be zero or higher.');
  if (nextTotal != null && (!Number.isFinite(nextTotal) || nextTotal < 0)) throw new Error('Total episodes or chapters must be zero or higher.');
  if (nextProgress != null && nextTotal != null && nextProgress > nextTotal) {
    const unit = entry.media === 'manhwa' ? 'chapters' : 'episodes';
    throw new Error(`Read or watched ${unit} cannot exceed the known total (${nextTotal}).`);
  }
  if ('year' in entry) entry.year = entry.year === '' || entry.year == null ? null : Number(entry.year);
  if ('title' in entry) entry.title = String(entry.title || '').trim().slice(0, 200);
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

async function searchAniList(search) {
  if (!search) return { results: [] };
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const cacheKey = `aurelis:metadata:v1:${normalizedSearch}`;
  try {
    const cached = sessionStorage.getItem(cacheKey);
    if (cached) {
      const record = JSON.parse(cached);
      if (Date.now() - record.savedAt < 30 * 60 * 1000) return record.value;
    }
  } catch { /* Session caching is an optimization; always keep search usable. */ }
  const response = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      query: `query ($search:String) { Page(perPage:25) { media(search:$search, sort:SEARCH_MATCH) { id siteUrl title { romaji english native } description(asHtml:false) startDate { year } endDate { year } status genres averageScore popularity coverImage { extraLarge large } studios(isMain:true) { nodes { name } } staff(perPage:10,sort:RELEVANCE) { edges { role node { name { full } } } } chapters episodes format } } }`,
      variables: { search }
    })
  });
  if (!response.ok) throw new Error('AniList search is unavailable. You can add the title manually.');
  const payload = await response.json();
  const value = {
    results: (payload.data?.Page?.media || []).map(item => ({
      id: item.id,
      title: item.title?.english || item.title?.romaji || item.title?.native || 'Untitled',
      alt_titles: [item.title?.romaji, item.title?.native].filter(Boolean),
      media: ['MANGA', 'ONE_SHOT', 'NOVEL'].includes(item.format) ? 'manhwa' : 'anime',
      description: (item.description || '').replace(/<[^>]*>/g, ' '),
      year: item.startDate?.year || null,
      release_status: item.status || '',
      cover: item.coverImage?.extraLarge || item.coverImage?.large || '',
      genres: item.genres || [],
      creator: item.studios?.nodes?.map(studio => studio.name).join(', ') || item.staff?.edges?.filter(edge => /story|art|author|artist|writer/i.test(edge.role)).slice(0, 3).map(edge => edge.node.name.full).join(', ') || item.staff?.edges?.slice(0, 2).map(edge => edge.node.name.full).join(', ') || '',
      total: item.episodes || item.chapters || null,
      external_id: String(item.id),
      external_rating: item.averageScore == null ? null : item.averageScore / 10,
      source_url: item.siteUrl || ''
    }))
  };
  try { sessionStorage.setItem(cacheKey, JSON.stringify({ savedAt: Date.now(), value })); } catch { /* Full storage must not prevent displaying results. */ }
  return value;
}

async function discoverAniList(media, genres = []) {
  const type = media === 'manhwa' ? 'MANGA' : 'ANIME';
  const genreKey = genres.slice(0, 3).sort().join(',');
  const key = `aurelis:discover:v1:${type}:${genreKey}`;
  try {
    const cached = sessionStorage.getItem(key);
    if (cached) {
      const record = JSON.parse(cached);
      if (Date.now() - record.savedAt < 60 * 60 * 1000) return record.value;
    }
  } catch { /* Cache availability must not block discovery. */ }
  const query = `query ($type: MediaType!, $genres: [String]) { trending: Page(page: 1, perPage: 8) { media(type: $type, sort: TRENDING_DESC) { id siteUrl title { romaji english native } description(asHtml: false) startDate { year } genres coverImage { extraLarge large } averageScore chapters episodes format } } popular: Page(page: 1, perPage: 8) { media(type: $type, sort: POPULARITY_DESC) { id siteUrl title { romaji english native } description(asHtml: false) startDate { year } genres coverImage { extraLarge large } averageScore chapters episodes format } } matched: Page(page: 1, perPage: 8) { media(type: $type, genre_in: $genres, sort: SCORE_DESC) { id siteUrl title { romaji english native } description(asHtml: false) startDate { year } genres coverImage { extraLarge large } averageScore chapters episodes format } } }`;
  const response = await fetch('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ query, variables: { type, genres: genreKey ? genreKey.split(',') : null } }) });
  if (!response.ok) throw new Error('Recommendations are temporarily unavailable. Try again in a moment.');
  const payload = await response.json();
  const mapMedia = item => ({ id: item.id, external_id: String(item.id), source_url: item.siteUrl || '', title: item.title?.english || item.title?.romaji || item.title?.native || 'Untitled', alt_titles: [item.title?.romaji, item.title?.native].filter(Boolean), media: type === 'MANGA' ? 'manhwa' : 'anime', description: (item.description || '').replace(/<[^>]*>/g, ' '), year: item.startDate?.year || null, cover: item.coverImage?.extraLarge || item.coverImage?.large || '', genres: item.genres || [], total: item.episodes || item.chapters || null, external_rating: item.averageScore == null ? null : item.averageScore / 10 });
  const results = payload.data || {};
  const value = { trending: (results.trending?.media || []).map(mapMedia), popular: (results.popular?.media || []).map(mapMedia), matched: (results.matched?.media || []).map(mapMedia) };
  try { sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), value })); } catch { /* Ignore unavailable session storage. */ }
  return value;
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
      review: '', review_spoiler: false, favorite: false, external_id: '', reading_url: '',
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
    const merged = { ...existing.data(), ...patch };
    if (merged.progress < 0 || (merged.total != null && merged.total < 0)) throw new Error('Progress and totals must be zero or higher.');
    if (merged.total != null && merged.progress > merged.total) {
      throw new Error(`${merged.media === 'manhwa' ? 'Read chapters' : 'Watched episodes'} cannot exceed the known total (${merged.total}).`);
    }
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
    if (blockedByMe.exists()) throw new Error('Messaging is unavailable for this reader.');
    const id = [user.uid, targetId].sort().join('_');
    const reference = doc(conversations, id);
    await runTransaction(db, async transaction => {
      const existing = await transaction.get(reference);
      if (!existing.exists()) transaction.set(reference, {
        participants: [user.uid, targetId].sort(),
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        lastMessage: '', lastSenderId: '', lastReadAt: { [user.uid]: serverTimestamp() }
      });
    });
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
    await runTransaction(db, async transaction => {
      const [current, blockedBySender] = await Promise.all([transaction.get(reference), transaction.get(senderBlock)]);
      if (!current.exists() || !current.data().participants?.includes(user.uid)) throw new Error('Conversation not found.');
      if (blockedBySender.exists()) throw new Error('Messaging is unavailable for this reader.');
      const lastReadAt = current.data().lastReadAt || {};
      transaction.set(messageRef, { senderId: user.uid, text, createdAt: serverTimestamp() });
      transaction.update(reference, {
        lastMessage: text.slice(0, 240), lastSenderId: user.uid,
        updatedAt: serverTimestamp(), lastReadAt: { ...lastReadAt, [user.uid]: serverTimestamp() }
      });
    });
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
  return onSnapshot(query(conversations, where('participants', 'array-contains', uid), limit(60)), snapshot => {
    const items = snapshot.docs.map(cleanDoc).sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
    callback(items, null);
  }, error => callback(null, error));
}

function cleanDoc(snapshot) {
  return { id: snapshot.id, ...snapshot.data() };
}

async function platformRequest(path, method, body, user) {
  const url = new URL(path, window.location.href);
  const route = url.pathname;
  const postMatch = /^\/api\/community\/posts(?:\/([^/]+))?$/.exec(route);
  if (postMatch) {
    const postId = postMatch[1];
    const postsRef = collection(db, 'posts');
    if (!postId && method === 'GET') {
      const snap = await getDocs(query(postsRef, limit(120)));
      const blocked = await getDocs(query(collection(db, 'users', user.uid, 'blocked'), limit(200)));
      const blockedIds = new Set(blocked.docs.map(item => item.id));
      let posts = snap.docs.map(cleanDoc).filter(item => !blockedIds.has(item.authorId));
      const category = url.searchParams.get('category');
      if (category && category !== 'all') posts = posts.filter(item => item.category === category);
      const sort = url.searchParams.get('sort') || 'newest';
      posts.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (sort === 'popular' ? (b.likeCount || 0) - (a.likeCount || 0) : String(b.createdAt || '').localeCompare(a.createdAt || '')));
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
      const username = clean(body.username, 24);
      if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) throw new Error('Choose a username with 3–24 letters, numbers, underscores, or hyphens.');
      await callFunction('claimUsername', { username });
      const { profile } = await callFunction('updatePublicProfile', body);
      return { profile: { id: user.uid, ...profile, username, email: user.email || '' } };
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
  if (route === '/api/community/manhwa-ratings' && method === 'GET') return callFunction('getManhwaRatings');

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
    const path = new URL(url, window.location.href).pathname;

    if (path === '/api/auth/signup' && method === 'POST') {
      const username = String(body.username || '').trim();
      if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) throw new Error('Choose a username with 3–24 letters, numbers, underscores, or hyphens.');
      await setPersistence(auth, browserLocalPersistence);
      const credential = await createUserWithEmailAndPassword(auth, String(body.email || '').trim(), String(body.password || ''));
      try {
        await updateProfile(credential.user, { displayName: String(body.displayName || username).slice(0, 48) });
        try {
          await callFunction('claimUsername', { username, displayName: body.displayName || username });
        } catch (error) {
          if (error.code !== 'functions/not-found' && error.code !== 'functions/unavailable') throw error;
          // Keep email/password registration usable on Spark before Functions are deployed.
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
      return await searchAniList(new URL(url, window.location.href).searchParams.get('q') || '');
    }
    if (path === '/api/discover' && method === 'GET') {
      const params = new URL(url, window.location.href).searchParams;
      const media = params.get('media') === 'manhwa' ? 'manhwa' : 'anime';
      const genres = params.getAll('genre').slice(0, 3);
      return await discoverAniList(media, genres);
    }

    const { user } = await signedInProfile();
    if (path === '/api/me' && method === 'GET') {
      const token = await getIdTokenResult(user);
      return { user: { ...await ensureProfile(user), admin: token.claims.admin === true } };
    }
    if (path === '/api/me' && method === 'PATCH') {
      const username = String(body.username || '').trim();
      if (!username) throw new Error('A username is required.');
      const current = await ensureProfile(user);
      try {
        const updated = await callFunction('saveProfile', body);
        const profile = await ensureProfile(user);
        return { user: { ...profile, ...updated.profile, id: user.uid, email: user.email || '' } };
      } catch (error) {
        if (error.code !== 'functions/not-found' && error.code !== 'functions/unavailable') throw error;
        if (username !== current.username) throw new Error('Username changes need Cloud Functions deployment for secure uniqueness.');
        const bio = String(body.bio || '').slice(0, 400);
        const avatar = String(body.avatar || '').slice(0, 1000);
        await updateDoc(profileRef(user), { bio, avatar });
        return {
          user: { ...current, username, bio, avatar },
          warning: 'Your bio and profile image were saved. Username changes and public profile settings need Cloud Functions deployment.'
        };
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
