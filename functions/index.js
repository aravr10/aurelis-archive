import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';

initializeApp();

const db = getFirestore();
const auth = getAuth();
const REGION = 'northamerica-northeast2';
const ADMIN_EMAIL = 'aravraina09@gmail.com';
const USERNAME = /^[\p{L}\p{N}_-]{3,24}$/u;
const now = () => new Date().toISOString();
const clean = (value, max = 2000) => String(value ?? '').trim().slice(0, max);
const userRef = uid => db.doc(`users/${uid}`);
const publicRef = uid => db.doc(`publicProfiles/${uid}`);
const usernameRef = name => db.doc(`usernames/${name.toLowerCase()}`);
const displayNameRef = name => db.doc(`displayNames/${name.normalize('NFKC').toLowerCase()}`);
const RESERVED_NAMES = new Set([
  'admin', 'administrator', 'aurelis', 'moderator', 'mod',
  'support', 'system', 'root', 'help', 'anonymous', 'staff', 'official'
]);

async function requireUser(request) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to continue.');
  const ref = userRef(request.auth.uid);
  const snap = await ref.get();
  if (snap.exists && ['suspended', 'banned'].includes(snap.get('accountStatus'))) {
    throw new HttpsError('permission-denied', 'This account cannot perform that action.');
  }
  return { uid: request.auth.uid, token: request.auth.token, ref, data: snap.data() || {} };
}

function requireAdmin(user) {
  if (user.token.admin !== true) throw new HttpsError('permission-denied', 'Administrator access is required.');
}

async function writeNotification(uid, type, actor, data = {}) {
  if (!uid || uid === actor.uid) return;
  const blocked = await db.doc(`users/${uid}/blocked/${actor.uid}`).get();
  if (blocked.exists) return;
  await db.collection(`users/${uid}/notifications`).add({
    type, actorId: actor.uid, actorName: actor.username || 'A reader',
    actorAvatar: actor.avatar || '', read: false, createdAt: now(), ...data
  });
}

async function isBlockedBetween(first, second) {
  const [left, right] = await Promise.all([
    db.doc(`users/${first}/blocked/${second}`).get(),
    db.doc(`users/${second}/blocked/${first}`).get()
  ]);
  return left.exists || right.exists;
}

async function actorFor(uid, token) {
  const snap = await userRef(uid).get();
  const profile = snap.data() || {};
  return { uid, username: profile.username || 'Reader', avatar: profile.avatar || '', email: token.email || '' };
}

function safePublicEntry(entry) {
  return {
    title: entry.title || '', media: entry.media || 'anime', status: entry.status || 'planning',
    cover: entry.cover || '', description: entry.description || '', year: entry.year ?? null,
    creator: entry.creator || '', publishers: entry.publishers || '', release_status: entry.release_status || '',
    genres: Array.isArray(entry.genres) ? entry.genres : [], rating: entry.rating ?? null,
    progress: entry.progress || 0, total: entry.total ?? null, favorite: entry.favorite === true,
    review: entry.review || '', review_spoiler: entry.review_spoiler === true,
    external_id: entry.external_id || '', updated_at: entry.updated_at || now()
  };
}

function computeReaderSummary(entries) {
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

async function syncPublicLibrary(uid, shared) {
  const destination = db.doc(`publicLibrary/${uid}`);
  if (!shared) {
    await db.recursiveDelete(destination);
    await publicRef(uid).set({ stats: FieldValue.delete(), favoriteGenres: FieldValue.delete(), topRated: FieldValue.delete() }, { merge: true }).catch(() => {});
    return;
  }
  const [entries, collections] = await Promise.all([
    db.collection(`users/${uid}/entries`).get(),
    db.collection(`users/${uid}/collections`).where('isPublic', '==', true).get()
  ]);
  const summary = computeReaderSummary(entries.docs.map(d => d.data()));
  await Promise.all([
    ...entries.docs.map(item => db.doc(`publicLibrary/${uid}/entries/${item.id}`).set(safePublicEntry(item.data()))),
    ...collections.docs.map(item => db.doc(`publicLibrary/${uid}/collections/${item.id}`).set({
      name: item.get('name') || '',
      description: clean(item.get('description'), 500),
      entry_ids: item.get('entry_ids') || [],
      position: item.get('position') || 0,
      updatedAt: now()
    })),
    publicRef(uid).set(summary, { merge: true })
  ]);
}

async function syncAuthorReferences(uid, username, avatar) {
  const [postsSnap, commentsSnap, activitySnap] = await Promise.all([
    db.collection('posts').where('authorId', '==', uid).limit(200).get(),
    db.collectionGroup('comments').where('authorId', '==', uid).limit(300).get(),
    db.collection('activity').where('uid', '==', uid).limit(100).get()
  ]);
  const ops = [];
  for (const docSnap of postsSnap.docs) ops.push({ ref: docSnap.ref, data: { authorName: username, authorAvatar: avatar } });
  for (const docSnap of commentsSnap.docs) ops.push({ ref: docSnap.ref, data: { authorName: username, authorAvatar: avatar } });
  for (const docSnap of activitySnap.docs) ops.push({ ref: docSnap.ref, data: { username } });
  for (let i = 0; i < ops.length; i += 400) {
    const batch = db.batch();
    for (const op of ops.slice(i, i + 400)) batch.update(op.ref, op.data);
    await batch.commit();
  }
}

async function commitProfileSave(user, input) {
  const username = clean(input.username, 24);
  const displayName = clean(input.displayName, 48) || username;
  if (!USERNAME.test(username)) {
    throw new HttpsError('invalid-argument', 'Choose a valid username (3–24 letters, numbers, underscores, or hyphens).');
  }
  if (displayName.length < 2 || /[\u0000-\u001f]/.test(displayName)) {
    throw new HttpsError('invalid-argument', 'Display name must contain 2–48 readable characters.');
  }
  const usernameKey = username.toLowerCase();
  const displayNameKey = displayName.normalize('NFKC').toLowerCase();
  if (RESERVED_NAMES.has(usernameKey) || RESERVED_NAMES.has(displayNameKey)) {
    throw new HttpsError('invalid-argument', 'That name is reserved. Choose another.');
  }
  const values = {
    displayName,
    bio: clean(input.bio, 500),
    avatar: clean(input.avatar, 1500),
    banner: clean(input.banner, 2000),
    favoriteAnime: clean(input.favoriteAnime, 200),
    favoriteManhwa: clean(input.favoriteManhwa, 200),
    profilePublic: input.profilePublic !== false,
    libraryPublic: input.libraryPublic === true,
    showActivity: input.showActivity !== false,
    updatedAt: now()
  };
  for (const [media, title] of [['anime', values.favoriteAnime], ['manhwa', values.favoriteManhwa]]) {
    if (!title) continue;
    const favorite = await db.collection(`users/${user.uid}/entries`).where('media', '==', media).where('title', '==', title).limit(1).get();
    if (favorite.empty) throw new HttpsError('failed-precondition', `Favorite ${media} must be selected from your library.`);
  }
  const nameRef = usernameRef(usernameKey);
  const displayRef = displayNameRef(displayNameKey);
  let oldUsername = '';
  let oldAvatar = '';
  await db.runTransaction(async tx => {
    const [nameReservation, displayReservation, oldProfile] = await Promise.all([
      tx.get(nameRef), tx.get(displayRef), tx.get(user.ref)
    ]);
    if (nameReservation.exists && nameReservation.get('uid') !== user.uid) {
      throw new HttpsError('already-exists', 'That username is already taken.');
    }
    if (displayReservation.exists && displayReservation.get('uid') !== user.uid) {
      throw new HttpsError('already-exists', 'That display name is already taken.');
    }
    oldUsername = oldProfile.get('username') || '';
    oldAvatar = oldProfile.get('avatar') || '';
    const oldName = oldProfile.get('usernameKey');
    const oldDisplay = oldProfile.get('displayNameKey');
    if (oldName && oldName !== usernameKey) {
      const ref = usernameRef(oldName);
      const reservation = await tx.get(ref);
      if (reservation.get('uid') === user.uid) tx.delete(ref);
    }
    if (oldDisplay && oldDisplay !== displayNameKey) {
      const ref = displayNameRef(oldDisplay);
      const reservation = await tx.get(ref);
      if (reservation.get('uid') === user.uid) tx.delete(ref);
    }
    tx.set(nameRef, { uid: user.uid, createdAt: FieldValue.serverTimestamp() });
    tx.set(displayRef, { uid: user.uid, createdAt: FieldValue.serverTimestamp() });
    tx.set(user.ref, {
      username, usernameKey, displayName, displayNameKey,
      email: user.token.email || '', ...values
    }, { merge: true });
    tx.set(publicRef(user.uid), {
      uid: user.uid, username, usernameKey, ...values
    }, { merge: true });
  });
  await auth.updateUser(user.uid, { displayName }).catch(() => {});
  if (oldUsername !== username || oldAvatar !== values.avatar) {
    await syncAuthorReferences(user.uid, username, values.avatar).catch(() => {});
  }
  await syncPublicLibrary(user.uid, values.libraryPublic);
  return { id: user.uid, username, usernameKey, displayNameKey, email: user.token.email || '', ...values };
}

export const claimUsername = onCall({ region: REGION }, async request => {
  const user = await requireUser(request);
  const name = clean(request.data?.username, 24);
  const displayName = clean(request.data?.displayName, 48) || name;
  if (!USERNAME.test(name)) throw new HttpsError('invalid-argument', 'Use 3–24 letters, numbers, underscores, or hyphens.');
  const key = name.toLowerCase();
  const displayKey = displayName.normalize('NFKC').toLowerCase();
  if (displayName.length < 2 || /[\u0000-\u001f]/.test(displayName) || RESERVED_NAMES.has(key) || RESERVED_NAMES.has(displayKey)) {
    throw new HttpsError('invalid-argument', 'That name is reserved or invalid. Choose another.');
  }
  const desiredRef = usernameRef(key);
  const desiredDisplayRef = displayNameRef(displayName);
  const profile = user.ref;
  const publicProfile = publicRef(user.uid);

  await db.runTransaction(async tx => {
    const [reserved, reservedDisplay, oldProfile] = await Promise.all([tx.get(desiredRef), tx.get(desiredDisplayRef), tx.get(profile)]);
    if (reserved.exists && reserved.get('uid') !== user.uid) throw new HttpsError('already-exists', 'That username is already taken.');
    if (reservedDisplay.exists && reservedDisplay.get('uid') !== user.uid) throw new HttpsError('already-exists', 'That display name is already taken.');
    const oldKey = oldProfile.get('usernameKey');
    const oldDisplayKey = oldProfile.get('displayNameKey');
    if (oldKey && oldKey !== key) {
      const oldRef = usernameRef(oldKey);
      const oldReservation = await tx.get(oldRef);
      if (oldReservation.get('uid') === user.uid) tx.delete(oldRef);
    }
    if (oldDisplayKey && oldDisplayKey !== displayKey) {
      const oldRef = displayNameRef(oldDisplayKey);
      const oldReservation = await tx.get(oldRef);
      if (oldReservation.get('uid') === user.uid) tx.delete(oldRef);
    }
    tx.set(desiredRef, { uid: user.uid, createdAt: FieldValue.serverTimestamp() });
    tx.set(desiredDisplayRef, { uid: user.uid, createdAt: FieldValue.serverTimestamp() });
    tx.set(profile, { username: name, usernameKey: key, displayName, displayNameKey: displayKey, email: user.token.email || '' }, { merge: true });
    tx.set(publicProfile, {
      uid: user.uid, username: name, usernameKey: key, displayName,
      avatar: oldProfile.get('avatar') || '', bio: oldProfile.get('bio') || '',
      profilePublic: oldProfile.get('profilePublic') !== false,
      libraryPublic: oldProfile.get('libraryPublic') === true,
      showActivity: oldProfile.get('showActivity') !== false,
      updatedAt: now()
    }, { merge: true });
  });
  await auth.updateUser(user.uid, { displayName }).catch(() => {});
  return { username: name, displayName };
});

export const updatePublicProfile = onCall({ region: REGION }, async request => {
  const user = await requireUser(request);
  const input = {
    username: request.data?.username || user.data.username,
    displayName: request.data?.displayName || user.data.displayName || user.data.username,
    ...request.data
  };
  const profile = await commitProfileSave(user, input);
  return { profile };
});

export const saveProfile = onCall({ region: REGION }, async request => {
  const user = await requireUser(request);
  const profile = await commitProfileSave(user, request.data || {});
  return { profile };
});

export const followUser = onCall({ region: REGION }, async request => {
  const actor = await requireUser(request);
  const targetId = clean(request.data?.targetId, 128);
  if (!targetId || targetId === actor.uid) throw new HttpsError('invalid-argument', 'Choose another profile to follow.');
  const targetProfile = await publicRef(targetId).get();
  if (!targetProfile.exists || targetProfile.get('profilePublic') === false) throw new HttpsError('not-found', 'That profile is unavailable.');
  if (await isBlockedBetween(actor.uid, targetId)) throw new HttpsError('permission-denied', 'This profile is unavailable.');
  const followingRef = db.doc(`users/${actor.uid}/following/${targetId}`);
  const followerRef = db.doc(`users/${targetId}/followers/${actor.uid}`);
  const blockedRef = db.doc(`users/${targetId}/blocked/${actor.uid}`);
  let following = false;
  await db.runTransaction(async tx => {
    const [current, blocked, actorProfile, targetDoc] = await Promise.all([
      tx.get(followingRef), tx.get(blockedRef), tx.get(publicRef(actor.uid)), tx.get(publicRef(targetId))
    ]);
    if (blocked.exists) throw new HttpsError('permission-denied', 'This profile is not available.');
    if (current.exists) {
      tx.delete(followingRef); tx.delete(followerRef); following = false;
      tx.set(publicRef(actor.uid), { uid: actor.uid, followingCount: Math.max(0, (actorProfile.get('followingCount') || 0) - 1) }, { merge: true });
      tx.set(publicRef(targetId), { uid: targetId, followerCount: Math.max(0, (targetDoc.get('followerCount') || 0) - 1) }, { merge: true });
    } else {
      tx.set(followingRef, { uid: targetId, createdAt: now() });
      tx.set(followerRef, { uid: actor.uid, createdAt: now() }); following = true;
      tx.set(publicRef(actor.uid), { uid: actor.uid, followingCount: (actorProfile.get('followingCount') || 0) + 1 }, { merge: true });
      tx.set(publicRef(targetId), { uid: targetId, followerCount: (targetDoc.get('followerCount') || 0) + 1 }, { merge: true });
    }
  });
  if (following) await writeNotification(targetId, 'follow', await actorFor(actor.uid, actor.token));
  return { following };
});

export const createPost = onCall({ region: REGION }, async request => {
  const user = await requireUser(request);
  const title = clean(request.data?.title, 180);
  const body = clean(request.data?.body, 8000);
  const category = clean(request.data?.category, 40);
  const allowed = ['anime', 'manhwa', 'recommendations', 'theories', 'reviews', 'general'];
  if (!title || body.length < 5 || !allowed.includes(category)) throw new HttpsError('invalid-argument', 'Add a title, a little more detail, and choose a category.');
  const limiter = db.doc(`users/${user.uid}/limits/community`);
  const actor = await actorFor(user.uid, user.token);
  const postRef = db.collection('posts').doc();
  const post = {
    title, body, category, spoiler: request.data?.spoiler === true,
    seriesId: clean(request.data?.seriesId, 128), seriesTitle: clean(request.data?.seriesTitle, 200),
    authorId: user.uid, authorName: actor.username, authorAvatar: actor.avatar,
    createdAt: now(), updatedAt: now(), commentCount: 0, likeCount: 0, dislikeCount: 0,
    locked: false, pinned: false
  };
  await db.runTransaction(async tx => {
    const current = await tx.get(limiter);
    const last = current.get('postAt')?.toMillis?.() || 0;
    if (Date.now() - last < 30_000) throw new HttpsError('resource-exhausted', 'Please wait a moment before posting again.');
    tx.create(postRef, post);
    tx.set(limiter, { postAt: FieldValue.serverTimestamp() }, { merge: true });
  });
  await db.collection('activity').add({ type: 'post', uid: user.uid, username: actor.username, postId: postRef.id, createdAt: now() });
  return { id: postRef.id, ...post };
});

export const createComment = onCall({ region: REGION }, async request => {
  const user = await requireUser(request);
  const postId = clean(request.data?.postId, 128);
  const parentId = clean(request.data?.parentId, 128);
  const text = clean(request.data?.text, 3000);
  if (!postId || text.length < 1) throw new HttpsError('invalid-argument', 'Write a comment first.');
  const postRef = db.doc(`posts/${postId}`);
  const postSnapshot = await postRef.get();
  if (!postSnapshot.exists) throw new HttpsError('not-found', 'Discussion not found.');
  if (await isBlockedBetween(user.uid, postSnapshot.get('authorId'))) throw new HttpsError('permission-denied', 'This discussion is unavailable.');
  const limiter = db.doc(`users/${user.uid}/limits/community`);
  const actor = await actorFor(user.uid, user.token);
  const ref = db.collection(`posts/${postId}/comments`).doc();
  let postData;
  await db.runTransaction(async tx => {
    const [post, currentLimit] = await Promise.all([tx.get(postRef), tx.get(limiter)]);
    if (!post.exists) throw new HttpsError('not-found', 'Discussion not found.');
    if (post.get('locked')) throw new HttpsError('failed-precondition', 'This discussion is locked.');
    const last = currentLimit.get('commentAt')?.toMillis?.() || 0;
    if (Date.now() - last < 3_000) throw new HttpsError('resource-exhausted', 'Please slow down before commenting again.');
    if (parentId) {
      const parent = await tx.get(db.doc(`posts/${postId}/comments/${parentId}`));
      if (!parent.exists) throw new HttpsError('not-found', 'The comment you are replying to no longer exists.');
    }
    postData = post.data();
    tx.create(ref, { id: ref.id, postId, parentId, text, spoiler: request.data?.spoiler === true, authorId: user.uid, authorName: actor.username, authorAvatar: actor.avatar, createdAt: now(), upvotes: 0, downvotes: 0 });
    tx.update(postRef, { commentCount: FieldValue.increment(1), updatedAt: now() });
    tx.set(limiter, { commentAt: FieldValue.serverTimestamp() }, { merge: true });
  });
  if (postData.authorId !== user.uid) await writeNotification(postData.authorId, 'comment', actor, { postId, postTitle: postData.title });
  return { id: ref.id };
});

export const reportContent = onCall({ region: REGION }, async request => {
  const user = await requireUser(request);
  const type = clean(request.data?.contentType, 20);
  const contentId = clean(request.data?.contentId, 128);
  const reason = clean(request.data?.reason, 40);
  const detail = clean(request.data?.detail, 1000);
  const postId = clean(request.data?.postId, 128);
  if (!['post', 'comment', 'message', 'user', 'metadata'].includes(type) || !contentId || !['inappropriate', 'spam', 'harassment', 'impersonation', 'incorrect-metadata', 'other'].includes(reason)) {
    throw new HttpsError('invalid-argument', 'Choose a valid report reason.');
  }
  let target;
  if (type === 'post') target = await db.doc(`posts/${contentId}`).get();
  if (type === 'comment') {
    if (!postId) throw new HttpsError('invalid-argument', 'A comment report must include its discussion id.');
    target = await db.doc(`posts/${postId}/comments/${contentId}`).get();
  }
  if (type === 'message') {
    if (!postId) throw new HttpsError('invalid-argument', 'A message report must include its conversation id.');
    const [conversation, message] = await Promise.all([
      db.doc(`conversations/${postId}`).get(),
      db.doc(`conversations/${postId}/messages/${contentId}`).get()
    ]);
    if (!conversation.exists || !conversation.get('participants')?.includes(user.uid) || !message.exists) throw new HttpsError('not-found', 'That message is unavailable.');
    target = message;
  }
  if (type === 'user') target = await publicRef(contentId).get();
  if (type !== 'metadata') {
    if (!target?.exists || (type === 'user' && contentId === user.uid)) throw new HttpsError('not-found', 'That content is unavailable.');
    if (type !== 'user' && (target.get('authorId') || target.get('senderId')) === user.uid) throw new HttpsError('failed-precondition', 'You cannot report your own content.');
  }
  const pending = db.collection('reports').where('reporterId', '==', user.uid).where('status', '==', 'pending').limit(5);
  const ref = db.collection('reports').doc();
  await db.runTransaction(async tx => {
    const recent = await tx.get(pending);
    if (recent.size >= 5) throw new HttpsError('resource-exhausted', 'You have several reports waiting for review.');
    tx.create(ref, {
      contentType: type, contentId, postId, reason, detail,
      metadataTitle: clean(request.data?.title, 200),
      sourceName: clean(request.data?.sourceName, 60),
      reporterId: user.uid, status: 'pending', createdAt: now(), reviewedAt: null, reviewedBy: null
    });
  });
  return { id: ref.id };
});

export const reactToPost = onCall({ region: REGION }, async request => {
  const user = await requireUser(request);
  const postId = clean(request.data?.postId, 128);
  const reaction = request.data?.reaction;
  if (!postId || !['like', 'dislike', 'none'].includes(reaction)) throw new HttpsError('invalid-argument', 'Choose like or dislike.');
  const postRef = db.doc(`posts/${postId}`), reactionRef = db.doc(`posts/${postId}/reactions/${user.uid}`);
  let result = 'none';
  let postData;
  await db.runTransaction(async tx => {
    const [post, previous] = await Promise.all([tx.get(postRef), tx.get(reactionRef)]);
    if (!post.exists) throw new HttpsError('not-found', 'Discussion not found.');
    if (await isBlockedBetween(user.uid, post.get('authorId'))) throw new HttpsError('permission-denied', 'This discussion is unavailable.');
    postData = post.data();
    const old = previous.get('type') || 'none';
    result = old === reaction ? 'none' : reaction;
    if (old !== 'none') tx.update(postRef, { [`${old}Count`]: FieldValue.increment(-1) });
    if (result !== 'none') {
      tx.set(reactionRef, { uid: user.uid, type: result, updatedAt: now() });
      tx.update(postRef, { [`${result}Count`]: FieldValue.increment(1) });
    } else tx.delete(reactionRef);
  });
  if (result !== 'none') await writeNotification(postData.authorId, 'reaction', await actorFor(user.uid, user.token), { postId, postTitle: postData.title });
  return { reaction: result };
});

export const blockUser = onCall({ region: REGION }, async request => {
  const user = await requireUser(request);
  const targetId = clean(request.data?.targetId, 128);
  if (!targetId || targetId === user.uid) throw new HttpsError('invalid-argument', 'Choose another account.');
  const targetProfile = await publicRef(targetId).get();
  if (!targetProfile.exists) throw new HttpsError('not-found', 'That profile is unavailable.');
  const blockRef = db.doc(`users/${user.uid}/blocked/${targetId}`);
  const following = db.doc(`users/${user.uid}/following/${targetId}`);
  const follower = db.doc(`users/${targetId}/followers/${user.uid}`);
  const followedBy = db.doc(`users/${targetId}/following/${user.uid}`);
  const myFollower = db.doc(`users/${user.uid}/followers/${targetId}`);
  const exists = await blockRef.get();
  if (exists.exists) await blockRef.delete(); else {
    await db.runTransaction(async tx => {
      const [currentFollowing, currentFollowedBy, actorProfile, targetDoc] = await Promise.all([
        tx.get(following), tx.get(followedBy), tx.get(publicRef(user.uid)), tx.get(publicRef(targetId))
      ]);
      tx.set(blockRef, { uid: targetId, createdAt: now() });
      tx.delete(following); tx.delete(follower); tx.delete(followedBy); tx.delete(myFollower);
      const actorFollowing = (actorProfile.get('followingCount') || 0) - (currentFollowing.exists ? 1 : 0);
      const actorFollowers = (actorProfile.get('followerCount') || 0) - (currentFollowedBy.exists ? 1 : 0);
      const targetFollowing = (targetDoc.get('followingCount') || 0) - (currentFollowedBy.exists ? 1 : 0);
      const targetFollowers = (targetDoc.get('followerCount') || 0) - (currentFollowing.exists ? 1 : 0);
      tx.set(publicRef(user.uid), { uid: user.uid, followingCount: Math.max(0, actorFollowing), followerCount: Math.max(0, actorFollowers) }, { merge: true });
      tx.set(publicRef(targetId), { uid: targetId, followingCount: Math.max(0, targetFollowing), followerCount: Math.max(0, targetFollowers) }, { merge: true });
    });
  }
  return { blocked: !exists.exists };
});

export const getManhwaRatings = onCall({ region: REGION, timeoutSeconds: 120 }, async request => {
  await requireUser(request);
  const cacheRef = db.doc('platform/manhwaRatings');
  const cached = await cacheRef.get();
  if (cached.exists && Number(cached.get('expiresAt') || 0) > Date.now()) {
    return {
      rankings: cached.get('rankings') || [],
      priorMean: cached.get('priorMean') || 0,
      minimumVotes: cached.get('minimumVotes') || 5
    };
  }

  const titles = new Map();
  let cursor = null;
  let ratingCount = 0;
  let ratingSum = 0;
  while (true) {
    let pageQuery = db.collectionGroup('entries').where('media', '==', 'manhwa').limit(500);
    if (cursor) pageQuery = pageQuery.startAfter(cursor);
    const page = await pageQuery.get();
    if (page.empty) break;
    for (const snapshot of page.docs) {
      // Only aggregate publicLibrary entries once; avoid double-counting or leaking private library ratings.
      if (snapshot.ref.parent.parent?.parent?.id !== 'publicLibrary') continue;
      const entry = snapshot.data();
      const score = Number(entry.rating);
      if (!Number.isFinite(score) || score < 0 || score > 10) continue;
      const normalized = clean(entry.title, 200).normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      const key = entry.external_id ? `ext-${clean(entry.external_id, 100)}` : `title-${normalized}`;
      if (!key || key === 'title-') continue;
      const record = titles.get(key) || {
        id: key,
        external_id: clean(entry.external_id, 100),
        title: clean(entry.title, 200),
        cover: clean(entry.cover, 4000),
        genres: Array.isArray(entry.genres) ? entry.genres.slice(0, 20) : [],
        sum: 0,
        count: 0
      };
      record.sum += score;
      record.count += 1;
      titles.set(key, record);
      ratingSum += score;
      ratingCount += 1;
    }
    cursor = page.docs.at(-1);
    if (page.size < 500) break;
  }
  const priorMean = ratingCount ? ratingSum / ratingCount : 0;
  const minimumVotes = ratingCount >= 25 ? 5 : Math.max(2, Math.ceil(ratingCount / 5) || 2);
  const rankings = [...titles.values()].map(item => ({
    id: item.id, external_id: item.external_id, title: item.title, cover: item.cover, genres: item.genres,
    averageRating: item.sum / item.count, ratingCount: item.count,
    weightedRating: (item.count / (item.count + minimumVotes)) * (item.sum / item.count) + (minimumVotes / (item.count + minimumVotes)) * priorMean
  })).sort((a, b) => b.weightedRating - a.weightedRating || b.ratingCount - a.ratingCount).slice(0, 200);
  await cacheRef.set({ rankings, priorMean, minimumVotes, expiresAt: Date.now() + 15 * 60 * 1000, updatedAt: now() });
  return { rankings, priorMean, minimumVotes };
});

async function listAllAuthUsers() {
  const all = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    all.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken);
  return all;
}

export const adminCommand = onCall({ region: REGION, timeoutSeconds: 60 }, async request => {
  const admin = await requireUser(request);
  requireAdmin(admin);
  const action = clean(request.data?.action, 40);
  const target = clean(request.data?.target, 160);
  const payload = request.data?.payload || {};
  const audit = { adminId: admin.uid, adminEmail: admin.token.email || '', action, target, createdAt: now(), result: 'success' };
  const finish = async result => {
    await db.collection('adminAudit').add({ ...audit, resultSummary: clean(JSON.stringify(result), 800) });
    return result;
  };
  try {
    switch (action) {
      case 'overview': {
        const [users, posts, reports, comments] = await Promise.all([
          listAllAuthUsers(),
          db.collection('posts').count().get(),
          db.collection('reports').where('status', '==', 'pending').count().get(),
          db.collectionGroup('comments').count().get()
        ]);
        let animeCount = 0;
        let manhwaCount = 0;
        let cursor = null;
        while (true) {
          let q = db.collectionGroup('entries').limit(500);
          if (cursor) q = q.startAfter(cursor);
          const page = await q.get();
          if (page.empty) break;
          for (const snap of page.docs) {
            if (snap.ref.parent.parent?.parent?.id !== 'users') continue;
            if (snap.get('media') === 'manhwa') manhwaCount += 1;
            else animeCount += 1;
          }
          cursor = page.docs.at(-1);
          if (page.size < 500) break;
        }
        const activeUsers = users.filter(user => !user.disabled).length;
        return await finish({
          users: users.length, activeUsers,
          posts: posts.data().count, comments: comments.data().count,
          anime: animeCount, manhwa: manhwaCount,
          pendingReports: reports.data().count
        });
      }
      case 'users': {
        const allUsers = await listAllAuthUsers();
        const q = clean(payload.query, 100).toLowerCase();
        const enriched = await Promise.all(allUsers.map(async u => {
          const p = await userRef(u.uid).get();
          return {
            uid: u.uid, email: u.email || '',
            username: p.get('username') || u.displayName || '',
            displayName: p.get('displayName') || u.displayName || '',
            createdAt: u.metadata.creationTime || '', disabled: u.disabled,
            status: p.get('accountStatus') || 'active',
            admin: u.customClaims?.admin === true
          };
        }));
        const rows = enriched.filter(u => !q || `${u.email} ${u.username} ${u.displayName} ${u.uid}`.toLowerCase().includes(q)).slice(0, 100);
        return await finish({ users: rows });
      }
      case 'user': {
        const found = await findUser(target);
        return await finish({ user: await adminUserInfo(found) });
      }
      case 'setAccountStatus': {
        const found = await findUser(target);
        if (found.uid === admin.uid) throw new HttpsError('failed-precondition', 'You cannot suspend or ban your own account.');
        const status = payload.status;
        if (!['active', 'suspended', 'banned'].includes(status)) throw new HttpsError('invalid-argument', 'Choose active, suspended, or banned.');
        await userRef(found.uid).set({ accountStatus: status, statusUpdatedAt: now(), statusUpdatedBy: admin.uid }, { merge: true });
        await auth.updateUser(found.uid, { disabled: status !== 'active' });
        if (status !== 'active') await auth.revokeRefreshTokens(found.uid);
        return await finish({ uid: found.uid, status });
      }
      case 'setAdmin': {
        const found = await findUser(target);
        if (found.uid === admin.uid && payload.grant === false) throw new HttpsError('failed-precondition', 'You cannot remove your own administrator access.');
        const currentClaims = found.customClaims || {};
        const claims = { ...currentClaims };
        if (payload.grant === true) claims.admin = true;
        else delete claims.admin;
        await db.collection('adminAudit').add({
          type: 'permission-snapshot', targetUid: found.uid, targetEmail: found.email || '',
          previousClaims: currentClaims, newClaims: claims, actorUid: admin.uid, createdAt: now()
        });
        await auth.setCustomUserClaims(found.uid, claims);
        await auth.revokeRefreshTokens(found.uid);
        await userRef(found.uid).set({ role: payload.grant === true ? 'admin' : 'user', roleUpdatedAt: now(), roleUpdatedBy: admin.uid }, { merge: true });
        return await finish({ uid: found.uid, admin: payload.grant === true, refreshRequired: true });
      }
      case 'auditAdmins': {
        const allUsers = await listAllAuthUsers();
        const admins = allUsers
          .filter(account => account.customClaims?.admin === true)
          .map(account => ({
            uid: account.uid,
            email: account.email || '',
            emailVerified: account.emailVerified === true,
            designated: String(account.email || '').toLowerCase() === ADMIN_EMAIL,
            customClaims: account.customClaims || {}
          }));
        return await finish({ dryRun: true, admins, unexpectedAdmins: admins.filter(a => !a.designated) });
      }
      case 'reconcileAdmins': {
        const allUsers = await listAllAuthUsers();
        const affected = allUsers.filter(account => account.customClaims?.admin === true && String(account.email || '').toLowerCase() !== ADMIN_EMAIL);
        const snapshot = affected.map(a => ({ uid: a.uid, email: a.email || '', previousClaims: a.customClaims || {} }));
        if (payload.confirm !== true) {
          return await finish({ dryRun: true, count: snapshot.length, affected: snapshot, message: 'Pass confirm:true to revoke non-designated admin claims after reviewing this dry run.' });
        }
        await db.collection('adminAudit').add({ type: 'bulk-admin-snapshot', createdAt: now(), actorUid: admin.uid, snapshot });
        for (const account of affected) {
          const claims = { ...(account.customClaims || {}) };
          delete claims.admin;
          await auth.setCustomUserClaims(account.uid, claims);
          await auth.revokeRefreshTokens(account.uid);
          await userRef(account.uid).set({ role: 'user', roleUpdatedAt: now(), roleUpdatedBy: admin.uid }, { merge: true });
        }
        return await finish({ dryRun: false, revokedCount: affected.length, revokedUids: affected.map(a => a.uid) });
      }
      case 'deleteUser': {
        const found = await findUser(target);
        if (found.uid === admin.uid) throw new HttpsError('failed-precondition', 'The admin command console cannot delete its signed-in administrator.');
        const profile = await userRef(found.uid).get();
        const key = profile.get('usernameKey');
        const displayKey = profile.get('displayNameKey');
        if (key) await usernameRef(key).delete().catch(() => {});
        if (displayKey) await displayNameRef(displayKey).delete().catch(() => {});
        await publicRef(found.uid).delete().catch(() => {});
        await db.recursiveDelete(db.doc(`publicLibrary/${found.uid}`)).catch(() => {});
        const userDoc = userRef(found.uid);
        await db.recursiveDelete(userDoc);
        const posts = await db.collection('posts').where('authorId', '==', found.uid).get();
        await Promise.all(posts.docs.map(doc => db.recursiveDelete(doc.ref)));
        const comments = await db.collectionGroup('comments').where('authorId', '==', found.uid).get();
        await Promise.all(comments.docs.map(doc => doc.ref.delete()));
        await auth.deleteUser(found.uid);
        return await finish({ uid: found.uid, deleted: true });
      }
      case 'posts': {
        const snap = await db.collection('posts').orderBy('createdAt', 'desc').limit(60).get();
        return await finish({ posts: snap.docs.map(d => ({ id: d.id, ...d.data() })) });
      }
      case 'post': {
        const post = await db.doc(`posts/${target}`).get();
        if (!post.exists) throw new HttpsError('not-found', 'Discussion not found.');
        const comments = await db.collection(`posts/${target}/comments`).orderBy('createdAt', 'asc').limit(100).get();
        return await finish({ post: { id: post.id, ...post.data() }, comments: comments.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
      }
      case 'deletePost': {
        const ref = db.doc(`posts/${target}`);
        await db.recursiveDelete(ref);
        return await finish({ id: target, deleted: true });
      }
      case 'deleteComment': {
        const [postId, commentId] = target.split('/');
        if (!postId || !commentId) throw new HttpsError('invalid-argument', 'Use postId/commentId for this action.');
        const commentRef = db.doc(`posts/${postId}/comments/${commentId}`);
        const childSnap = await db.collection(`posts/${postId}/comments`).where('parentId', '==', commentId).get();
        const deletedTotal = 1 + childSnap.size;
        await Promise.all([commentRef.delete(), ...childSnap.docs.map(d => d.ref.delete())]);
        const postDoc = await db.doc(`posts/${postId}`).get();
        if (postDoc.exists) {
          const nextCount = Math.max(0, Number(postDoc.get('commentCount') || 0) - deletedTotal);
          await postDoc.ref.update({ commentCount: nextCount });
        }
        return await finish({ id: target, deleted: true, deletedCount: deletedTotal });
      }
      case 'moderatePost': {
        if (!['lock', 'unlock', 'pin', 'unpin'].includes(payload.mode)) throw new HttpsError('invalid-argument', 'Choose lock, unlock, pin, or unpin.');
        const values = { updatedAt: now() };
        if (payload.mode === 'lock' || payload.mode === 'unlock') values.locked = payload.mode === 'lock';
        else values.pinned = payload.mode === 'pin';
        await db.doc(`posts/${target}`).update(values);
        return await finish({ id: target, ...values });
      }
      case 'reports': {
        const snap = await db.collection('reports').where('status', '==', 'pending').orderBy('createdAt', 'desc').limit(100).get();
        return await finish({ reports: snap.docs.map(d => ({ id: d.id, ...d.data() })) });
      }
      case 'report': {
        const report = await db.doc(`reports/${target}`).get();
        if (!report.exists) throw new HttpsError('not-found', 'Report not found.');
        const data = report.data();
        let content = null;
        if (data.contentType === 'post') {
          const item = await db.doc(`posts/${data.contentId}`).get();
          if (item.exists) content = { id: item.id, ...item.data() };
        } else if (data.contentType === 'comment' && data.postId) {
          const item = await db.doc(`posts/${data.postId}/comments/${data.contentId}`).get();
          if (item.exists) content = { id: item.id, ...item.data() };
        } else if (data.contentType === 'message' && data.postId) {
          const item = await db.doc(`conversations/${data.postId}/messages/${data.contentId}`).get();
          if (item.exists) content = { id: item.id, ...item.data() };
        } else if (data.contentType === 'user') {
          const item = await publicRef(data.contentId).get();
          if (item.exists) content = { uid: item.id, username: item.get('username'), displayName: item.get('displayName'), bio: item.get('bio') };
        }
        return await finish({ report: { id: report.id, ...data }, content });
      }
      case 'dismissReport': {
        await db.doc(`reports/${target}`).update({ status: 'dismissed', reviewedAt: now(), reviewedBy: admin.uid });
        return await finish({ id: target, status: 'dismissed' });
      }
      case 'resolveReport': {
        const reportRef = db.doc(`reports/${target}`);
        const report = await reportRef.get();
        if (!report.exists) throw new HttpsError('not-found', 'Report not found.');
        const data = report.data();
        if (payload.remove === true && data.contentType === 'post') await db.recursiveDelete(db.doc(`posts/${data.contentId}`));
        if (payload.remove === true && data.contentType === 'comment' && data.postId) {
          await db.doc(`posts/${data.postId}/comments/${data.contentId}`).delete();
          await db.doc(`posts/${data.postId}`).update({ commentCount: FieldValue.increment(-1) }).catch(() => {});
        }
        if (payload.remove === true && data.contentType === 'message' && data.postId) {
          await db.doc(`conversations/${data.postId}/messages/${data.contentId}`).delete();
        }
        await reportRef.update({ status: 'resolved', reviewedAt: now(), reviewedBy: admin.uid, resolution: clean(payload.resolution, 300) });
        return await finish({ id: target, status: 'resolved', removed: payload.remove === true });
      }
      case 'announcement': {
        const text = clean(payload.message, 1500);
        if (!text) throw new HttpsError('invalid-argument', 'Write an announcement first.');
        const ref = await db.collection('announcements').add({ text, authorId: admin.uid, authorName: admin.data.username || 'Admin', pinned: true, createdAt: now(), active: true });
        return await finish({ id: ref.id, text });
      }
      case 'setCategory': {
        const category = clean(payload.category, 40);
        const label = clean(payload.label, 60);
        if (!/^[a-z0-9-]{2,40}$/.test(category) || !label) throw new HttpsError('invalid-argument', 'Provide a category key and label.');
        await db.doc(`platform/categories/${category}`).set({ key: category, label, active: payload.active !== false, updatedAt: now(), updatedBy: admin.uid }, { merge: true });
        return await finish({ category, label });
      }
      case 'dismissAnnouncement': {
        await db.doc(`announcements/${target}`).update({ active: false, updatedAt: now() });
        return await finish({ id: target, active: false });
      }
      default:
        throw new HttpsError('invalid-argument', 'That administrator operation is not supported.');
    }
  } catch (error) {
    audit.result = 'error';
    audit.resultSummary = clean(error.message, 500);
    await db.collection('adminAudit').add(audit);
    throw error;
  }
});

async function findUser(identifier) {
  const input = clean(identifier, 160);
  const reservation = await usernameRef(input.toLowerCase()).get();
  if (reservation.exists) return auth.getUser(reservation.get('uid'));
  try { return await auth.getUser(input); } catch {}
  try { return await auth.getUserByEmail(input); } catch {}
  throw new HttpsError('not-found', 'User not found.');
}

async function adminUserInfo(user) {
  const profile = await userRef(user.uid).get();
  const [posts, comments] = await Promise.all([
    db.collection('posts').where('authorId', '==', user.uid).count().get(),
    db.collectionGroup('comments').where('authorId', '==', user.uid).count().get()
  ]);
  return {
    uid: user.uid, email: user.email || '',
    username: profile.get('username') || '',
    displayName: profile.get('displayName') || '',
    createdAt: user.metadata.creationTime,
    status: profile.get('accountStatus') || 'active',
    posts: posts.data().count, comments: comments.data().count,
    admin: user.customClaims?.admin === true
  };
}

export const initializeAdministrator = onCall({ region: REGION }, async request => {
  const uid = request.auth?.uid;
  const email = String(request.auth?.token.email || '').toLowerCase();
  if (!uid || email !== ADMIN_EMAIL || request.auth.token.email_verified !== true) {
    throw new HttpsError('permission-denied', `Sign in to the verified ${ADMIN_EMAIL} account to initialize the administrator role.`);
  }
  const allUsers = await listAllAuthUsers();
  const unexpectedAdmins = allUsers
    .filter(account => account.uid !== uid && account.customClaims?.admin === true)
    .map(account => ({ uid: account.uid, email: account.email || '', previousClaims: account.customClaims || {} }));

  const current = await auth.getUser(uid);
  const previousClaims = current.customClaims || {};
  await db.collection('adminAudit').add({
    type: 'initialize-administrator',
    uid, email, previousClaims, unexpectedAdmins,
    dryRunReportOnlyForOthers: true,
    createdAt: now()
  });
  await auth.setCustomUserClaims(uid, { ...previousClaims, admin: true });
  await userRef(uid).set({ role: 'admin', roleGrantedAt: now() }, { merge: true });
  return {
    initialized: true,
    refreshRequired: true,
    unexpectedAdmins: unexpectedAdmins.map(a => ({ uid: a.uid, email: a.email }))
  };
});

export const syncPublicEntry = onDocumentWritten({ document: 'users/{uid}/entries/{entryId}', region: REGION }, async event => {
  const { uid, entryId } = event.params;
  const target = db.doc(`publicLibrary/${uid}/entries/${entryId}`);
  const after = event.data?.after;
  const profile = await publicRef(uid).get();
  if (profile.get('libraryPublic') !== true) {
    await target.delete().catch(() => {});
    return;
  }
  if (!after?.exists) await target.delete().catch(() => {});
  else await target.set(safePublicEntry(after.data()));
  const allEntries = await db.collection(`users/${uid}/entries`).get();
  await publicRef(uid).set(computeReaderSummary(allEntries.docs.map(d => d.data())), { merge: true });
});

export const logPublicEntryActivity = onDocumentWritten({ document: 'users/{uid}/entries/{entryId}', region: REGION }, async event => {
  if (!event.data?.after?.exists) return;
  const { uid } = event.params;
  const profile = await publicRef(uid).get();
  if (!profile.exists || profile.get('showActivity') !== true) return;
  const entry = event.data.after.data();
  await db.collection('activity').add({
    type: 'library-update', uid, username: profile.get('username') || 'Reader',
    title: entry.title || '', media: entry.media || 'anime', status: entry.status || 'planning',
    createdAt: now()
  });
});

export const syncPublicCollection = onDocumentWritten({ document: 'users/{uid}/collections/{collectionId}', region: REGION }, async event => {
  const { uid, collectionId } = event.params;
  const target = db.doc(`publicLibrary/${uid}/collections/${collectionId}`);
  const after = event.data?.after;
  if (!after?.exists || after.get('isPublic') !== true || !(await publicRef(uid).get()).get('libraryPublic')) {
    await target.delete().catch(() => {}); return;
  }
  const item = after.data();
  await target.set({ name: item.name || '', description: item.description || '', entry_ids: item.entry_ids || [], position: item.position || 0, updatedAt: now() });
});

export const usernameSignIn = onCall({ region: REGION }, async request => {
  const name = clean(request.data?.username, 24);
  const password = String(request.data?.password || '');
  if (!USERNAME.test(name) || password.length < 1) throw new HttpsError('invalid-argument', 'Enter a valid username and password.');
  const reservation = await usernameRef(name.toLowerCase()).get();
  if (!reservation.exists) throw new HttpsError('unauthenticated', 'Username or password is incorrect.');
  const privateProfile = await userRef(reservation.get('uid')).get();
  const email = privateProfile.get('email');
  if (!email) throw new HttpsError('failed-precondition', 'This account needs email sign-in before username sign-in can be used.');
  const apiKey = process.env.FIREBASE_WEB_API_KEY;
  if (!apiKey) throw new HttpsError('failed-precondition', 'Set FIREBASE_WEB_API_KEY in the Cloud Functions environment before enabling username sign-in.');
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: false })
  });
  if (!response.ok) throw new HttpsError('unauthenticated', 'Username or password is incorrect.');
  return { token: await auth.createCustomToken(reservation.get('uid')) };
});
