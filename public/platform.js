import { api, watchConversationMessages, watchConversations } from './backend.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const safeImageUrl = value => {
  try {
    const url = new URL(String(value || ''), window.location.href);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
};
const categories = [['all', 'All discussions'], ['anime', 'Anime'], ['manhwa', 'Manhwa'], ['recommendations', 'Recommendations'], ['theories', 'Theories'], ['reviews', 'Reviews'], ['general', 'General']];
const cardImage = p => safeImageUrl(p.avatar) ? `<img class="social-avatar" src="${esc(safeImageUrl(p.avatar))}" alt="">` : `<span class="social-avatar social-avatar-empty">${esc((p.displayName || p.username || 'R')[0].toUpperCase())}</span>`;
const categoryName = value => categories.find(item => item[0] === value)?.[1] || 'General';
const dateLabel = value => value ? new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'Just now';
const timeLabel = value => {
  const date = value?.toDate ? value.toDate() : new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? 'Just now' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
let conversationListUnsubscribe = null;
let messagesUnsubscribe = null;
let listeningToConversation = '';

export async function loadPlatformView(view, state) {
  state.platform ||= {};
  if (view !== 'messages') {
    conversationListUnsubscribe?.(); conversationListUnsubscribe = null;
    messagesUnsubscribe?.(); messagesUnsubscribe = null; listeningToConversation = '';
  }
  if (view === 'community') {
    const [feed, announcements] = await Promise.all([
      api(`/api/community/posts?category=${encodeURIComponent(state.communityCategory || 'all')}&sort=${encodeURIComponent(state.communitySort || 'newest')}`),
      api('/api/community/announcements')
    ]);
    state.platform.posts = feed.posts;
    state.platform.announcements = announcements.announcements;
  } else if (view === 'discover') {
    const preferredGenres = media => {
      const ranked = state.entries.filter(item => item.media === media && (Number(item.rating) >= 7 || item.favorite || item.status === 'completed'));
      const counts = ranked.flatMap(item => item.genres || []).reduce((all, genre) => { all[genre] = (all[genre] || 0) + 1; return all; }, {});
      return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([genre]) => genre);
    };
    const results = await Promise.allSettled([
      api(`/api/profiles?q=${encodeURIComponent(state.discoverQuery || '')}`),
      api(`/api/social/following?uid=${encodeURIComponent(state.user.id)}`),
      api('/api/social/activity'),
      api(`/api/discover?media=anime${preferredGenres('anime').map(genre => `&genre=${encodeURIComponent(genre)}`).join('')}`),
      api(`/api/discover?media=manhwa${preferredGenres('manhwa').map(genre => `&genre=${encodeURIComponent(genre)}`).join('')}`),
      api('/api/community/manhwa-ratings')
    ]);
    const [people, follow, activity, anime, manhwa, ratings] = results.map(result => result.status === 'fulfilled' ? result.value : null);
    state.platform.profiles = people?.profiles || [];
    state.platform.followingIds = new Set((follow?.profiles || []).map(item => item.uid || item.id));
    state.platform.activity = activity?.activity || [];
    state.platform.recommendations = { anime: anime || null, manhwa: manhwa || null };
    state.platform.manhwaRatings = ratings?.rankings || [];
    state.platform.manhwaRatingsUnavailable = !ratings;
    state.platform.discoverErrors = results.map((result, index) => result.status === 'rejected' ? index : -1).filter(index => index >= 0);
  } else if (view === 'profile') {
    const id = state.profileId || state.user.id;
    const result = await api(`/api/profiles/${encodeURIComponent(id)}`);
    state.platform.profile = result.profile;
    state.platform.profileLibrary = result.library;
    state.platform.followingIds ||= new Set();
    if (id !== state.user.id) {
      const following = await api('/api/social/following');
      state.platform.followingIds = new Set(following.profiles.map(item => item.uid || item.id));
    }
  } else if (view === 'notifications') {
    const result = await api('/api/social/notifications');
    state.platform.notifications = result.notifications;
  } else if (view === 'admin') {
    const user = await api('/api/admin/identity');
    state.user.admin = user.admin === true;
    if (state.user.admin) state.platform.adminOverview = await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'overview' }) });
    else state.platform.adminOverview = null;
  } else if (view === 'messages') {
    const result = await api('/api/messages/conversations');
    state.platform.conversations = result.conversations;
    state.platform.messageReaders ||= [];
    if (conversationListUnsubscribe) conversationListUnsubscribe();
    conversationListUnsubscribe = watchConversations(state.user.id, (conversations, error) => {
      if (error) { state.platform.messagesError = error.message; return; }
      const previous = new Map((state.platform.conversations || []).map(item => [item.id, item.otherProfile]));
      state.platform.conversations = conversations.map(item => ({ ...item, otherProfile: previous.get(item.id) || item.otherProfile }));
      if (state.platform.activeConversationId && !conversations.some(item => item.id === state.platform.activeConversationId)) state.platform.activeConversationId = '';
      refreshLiveMessages(state);
    });
    const activeId = state.platform.activeConversationId;
    if (activeId && result.conversations.some(item => item.id === activeId)) {
      const detail = await api(`/api/messages/conversations/${encodeURIComponent(activeId)}`);
      state.platform.selectedConversation = detail.conversation;
      state.platform.messages = detail.messages;
      await api(`/api/messages/conversations/${encodeURIComponent(activeId)}`, { method: 'PATCH', body: JSON.stringify({ read: true }) });
      if (listeningToConversation !== activeId) {
        messagesUnsubscribe?.();
        listeningToConversation = activeId;
        messagesUnsubscribe = watchConversationMessages(activeId, (messages, error) => {
          if (error) state.platform.messagesError = error.message;
          else { state.platform.messages = messages; state.platform.messagesError = ''; }
          refreshLiveMessages(state);
        });
      }
    } else {
      state.platform.activeConversationId = '';
      state.platform.selectedConversation = null;
      state.platform.messages = [];
      messagesUnsubscribe?.(); messagesUnsubscribe = null; listeningToConversation = '';
    }
  }
}

function personCard(person, state) {
  const following = state.platform?.followingIds?.has(person.uid || person.id);
  return `<article class="person-card">${cardImage(person)}<div class="person-copy"><button class="person-name" data-open-profile="${esc(person.uid || person.id)}">${esc(person.displayName || person.username || 'Reader')}</button><span>@${esc(person.username || 'reader')}</span><p>${esc(person.bio || 'Collecting stories, one page at a time.')}</p><div class="person-counts"><span>${Number(person.followerCount || 0)} followers</span><span>${Number(person.followingCount || 0)} following</span></div></div><div class="person-actions"><button class="btn ${following ? 'btn-glass' : 'btn-primary'}" data-follow="${esc(person.uid || person.id)}">${following ? 'Following' : 'Follow'}</button>${person.uid !== state.user.id ? `<button class="btn btn-subtle" data-message-user="${esc(person.uid || person.id)}">Message</button><button class="text-button" data-block="${esc(person.uid || person.id)}">Block</button>` : ''}</div></article>`;
}

function discussionCard(post) {
  return `<article class="discussion-card"><div class="discussion-head">${cardImage({ displayName: post.authorName, username: post.authorName, avatar: post.authorAvatar })}<div><button class="person-name" data-open-profile="${esc(post.authorId)}">${esc(post.authorName || 'Reader')}</button><span>${dateLabel(post.createdAt)} · ${categoryName(post.category)}</span></div>${post.pinned ? '<span class="discussion-pinned">Pinned</span>' : ''}</div>${post.seriesTitle ? `<span class="discussion-series">${esc(post.seriesTitle)}</span>` : ''}<button class="discussion-title" data-post="${esc(post.id)}">${esc(post.title)}</button>${post.spoiler ? '<span class="spoiler-label">Contains spoilers</span><details class="spoiler"><summary>Reveal discussion</summary><p>${esc(post.body)}</p></details>' : `<p>${esc(post.body)}</p>`}<div class="discussion-actions"><button data-react="${esc(post.id)}" data-reaction="like">↑ ${Number(post.likeCount || 0)}</button><button data-react="${esc(post.id)}" data-reaction="dislike">↓ ${Number(post.dislikeCount || 0)}</button><button data-post="${esc(post.id)}">${Number(post.commentCount || 0)} replies</button><button data-report="post" data-id="${esc(post.id)}">Report</button></div></article>`;
}

function discussionDetail(selected) {
  const post = selected.post;
  const comments = selected.comments || [];
  return `<button class="back-link" data-clear-post>← Community</button>${discussionCard(post)}<section class="comment-section"><h2>Discussion</h2>${comments.map(comment => `<article class="comment-card" style="--comment-depth:${comment.parentId ? 1 : 0}">${cardImage({ displayName: comment.authorName, username: comment.authorName, avatar: comment.authorAvatar })}<div><strong>${esc(comment.authorName || 'Reader')}</strong><span>${dateLabel(comment.createdAt)}</span><p>${comment.spoiler ? `<details class="spoiler"><summary>Reveal spoiler</summary>${esc(comment.text)}</details>` : esc(comment.text)}</p><button class="text-button" data-reply-comment="${esc(comment.id)}">Reply</button><button class="text-button danger" data-report="comment" data-id="${esc(comment.id)}">Report</button></div></article>`).join('') || '<p class="empty-note">Start the conversation.</p>'}<form id="comment-form" class="community-form"><input type="hidden" name="parentId"><label>Your reply<textarea name="text" required maxlength="3000" placeholder="Add a thoughtful reply…"></textarea></label><label class="check-row"><input type="checkbox" name="spoiler"> Contains spoilers</label><button class="btn btn-primary">Post reply</button></form></section>`;
}

function communityView(state) {
  const p = state.platform || {};
  const posts = p.posts || [];
  const postBody = state.selectedPost ? discussionDetail(state.selectedPost) : `<section class="community-composer"><div><p class="eyebrow">YOUR COMMUNITY</p><h2>Start a discussion</h2><p>Share a theory, recommendation, or review with other readers.</p></div><form id="post-form" class="community-form"><label>Post title<input name="title" required maxlength="180" placeholder="What have you been thinking about?"></label><div class="form-two"><label>Category<select name="category">${categories.slice(1).map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}</select></label><label>Series, optional<input name="seriesTitle" maxlength="200" placeholder="Attach a title"></label></div><label>Discussion<textarea name="body" required minlength="5" maxlength="8000" placeholder="Add context and invite others in…"></textarea></label><label class="check-row"><input type="checkbox" name="spoiler"> Contains spoilers</label><button class="btn btn-primary">Publish discussion</button></form></section><div class="announcement-stack">${(p.announcements || []).map(item => `<article class="announcement-card"><span>✦ ANNOUNCEMENT</span><strong>${esc(item.text)}</strong><small>${dateLabel(item.createdAt)}</small></article>`).join('')}</div><div class="feed-controls"><div class="category-pills">${categories.map(([id, label]) => `<button class="${(state.communityCategory || 'all') === id ? 'selected' : ''}" data-community-category="${id}">${label}</button>`).join('')}</div><select id="community-sort"><option value="newest" ${(state.communitySort || 'newest') === 'newest' ? 'selected' : ''}>Newest</option><option value="popular" ${state.communitySort === 'popular' ? 'selected' : ''}>Popular</option><option value="trending" ${state.communitySort === 'trending' ? 'selected' : ''}>Trending</option></select></div><div class="discussion-list">${posts.map(discussionCard).join('') || '<div class="library-empty"><div class="empty-mark">✦</div><h3>A new community space</h3><p>Start a conversation; there are no posts yet.</p></div>'}</div>`;
  return `<section class="platform-heading"><div><p class="eyebrow">THE READING ROOM</p><h1>Community</h1><p>Talk through the stories that stay with you.</p></div><span class="platform-count">${posts.length} recent discussions</span></section>${postBody}`;
}

function discoverView(state) {
  const people = state.platform?.profiles || [];
  const activity = state.platform?.activity || [];
  const recommendations = state.platform?.recommendations || {};
  const libraryIds = new Set(state.entries.map(item => item.external_id).filter(Boolean));
  const titleShelf = (heading, note, items) => `<section class="shelf-section discover-shelf"><div class="section-row"><div><h2>${heading}</h2><p>${note}</p></div></div><div class="discover-title-grid">${(items || []).map(item => `<article class="discover-title-card">${safeImageUrl(item.cover) ? `<img src="${esc(safeImageUrl(item.cover))}" alt="Cover for ${esc(item.title)}" loading="lazy">` : '<div class="public-title-placeholder">A</div>'}<div><span>${esc((item.genres || []).slice(0, 2).join(' · ') || (item.media === 'anime' ? 'Anime' : 'Manhwa'))}${item.year ? ` · ${item.year}` : ''}</span><h3>${esc(item.title)}</h3>${item.external_rating != null ? `<strong>External AniList score ${Number(item.external_rating).toFixed(1)} / 10</strong>` : ''}<button class="btn btn-subtle" data-add-discover="${esc(item.external_id)}" ${libraryIds.has(String(item.external_id)) ? 'disabled' : ''}>${libraryIds.has(String(item.external_id)) ? 'In your library' : '＋ Add to library'}</button></div></article>`).join('') || `<p class="empty-note">${state.platform?.discoverErrors?.includes(3) && heading.startsWith('Anime') || state.platform?.discoverErrors?.includes(4) && heading.startsWith('Manhwa') ? 'AniList recommendations could not load. Check your connection and try Discover again.' : 'Add some titles to build a personal recommendation profile.'}</p>`}</div></section>`;
  const titles = Object.fromEntries(['anime', 'manhwa'].map(media => {
    const results = recommendations[media] || {};
    return [media, results ? [...new Map([...(results.matched || []), ...(results.trending || []), ...(results.popular || [])].map(item => [String(item.external_id), item])).values()] : []];
  }));
  const rankings = state.platform?.manhwaRatings || [];
  const ratingGenres = [...new Set(rankings.flatMap(item => item.genres || []))].sort();
  const visibleRankings = rankings.filter(item => !state.platform.ratingGenre || state.platform.ratingGenre === 'all' || (item.genres || []).includes(state.platform.ratingGenre)).sort((a, b) => state.platform.ratingSort === 'average' ? b.averageRating - a.averageRating : state.platform.ratingSort === 'count' ? b.ratingCount - a.ratingCount : b.weightedRating - a.weightedRating);
  const ratingShelf = `<section class="shelf-section global-ratings"><div class="section-row"><div><h2>Global manhwa ratings</h2><p>Bayesian scores balance reader average with rating count. Only public-library ratings appear here; AniList scores stay separate.</p></div></div><div class="rating-controls"><label>Genre<select id="global-rating-genre"><option value="all">All genres</option>${ratingGenres.map(genre => `<option value="${esc(genre)}" ${state.platform.ratingGenre === genre ? 'selected' : ''}>${esc(genre)}</option>`).join('')}</select></label><label>Sort by<select id="global-rating-sort"><option value="weighted" ${!state.platform.ratingSort || state.platform.ratingSort === 'weighted' ? 'selected' : ''}>Weighted rating</option><option value="count" ${state.platform.ratingSort === 'count' ? 'selected' : ''}>Number of ratings</option><option value="average" ${state.platform.ratingSort === 'average' ? 'selected' : ''}>Average rating</option></select></label></div>${visibleRankings.length ? `<div class="rating-rank-list">${visibleRankings.map((item, index) => `<article class="rating-rank-card">${safeImageUrl(item.cover) ? `<img src="${esc(safeImageUrl(item.cover))}" alt="Cover for ${esc(item.title)}" loading="lazy">` : '<div class="public-title-placeholder">A</div>'}<strong class="rank-number">#${index + 1}</strong><div><h3>${esc(item.title)}</h3><p>${(item.genres || []).slice(0, 3).map(esc).join(' · ') || 'Manhwa'}</p></div><div class="rank-score"><strong>${Number(item.weightedRating).toFixed(2)}</strong><small>weighted</small></div><div class="rank-score"><strong>${Number(item.averageRating).toFixed(2)}</strong><small>average · ${Number(item.ratingCount)} ratings</small></div></article>`).join('')}</div>` : `<p class="empty-note">${state.platform.manhwaRatingsUnavailable ? 'Community rankings need deployed Cloud Functions and public-library ratings.' : 'No public manhwa ratings yet.'}</p>`}</section>`;
  return `<section class="platform-heading"><div><p class="eyebrow">YOUR NEXT CHAPTER</p><h1>Discover</h1><p>Trending, popular, and genre-matched stories from AniList, alongside readers from Aurelis.</p></div></section>${titleShelf('Anime for you', 'Based on the genres and favorites in your archive. Scores shown are external AniList scores.', titles.anime)}${titleShelf('Manhwa for you', 'Explore popular and genre-matched manga and manhwa.', titles.manhwa)}${ratingShelf}<form id="discover-form" class="discover-search"><input name="query" value="${esc(state.discoverQuery || '')}" placeholder="Search by username, name, or bio"><button class="btn btn-primary">Search readers</button></form><div class="platform-columns"><section><div class="section-row"><div><h2>Readers to follow</h2><p>Public profiles from the Aurelis community.</p></div></div><div class="people-list">${people.map(person => personCard(person, state)).join('') || '<p class="empty-note">No readers matched. Try another search.</p>'}</div></section><aside class="activity-panel"><h2>From your circle</h2><p>Recent public activity from readers you follow.</p>${activity.map(item => `<article class="activity-item"><span>${item.type === 'post' ? '✦' : '↗'}</span><div><strong>${esc(item.username || 'Reader')}</strong><p>${item.type === 'post' ? 'started a discussion' : 'updated their archive'}</p><small>${dateLabel(item.createdAt)}</small></div></article>`).join('') || '<p class="empty-note">Follow a reader and their public activity will appear here.</p>'}</aside></div>`;
}

function conversationList(state) {
  const conversations = state.platform?.conversations || [];
  return conversations.map(item => {
    const other = item.otherProfile || {};
    const unread = item.lastSenderId !== state.user.id
      && (item.updatedAt?.toMillis?.() || 0) > (item.lastReadAt?.[state.user.id]?.toMillis?.() || 0);
    return `<button class="conversation-row ${state.platform.activeConversationId === item.id ? 'selected' : ''}" data-conversation="${esc(item.id)}">${cardImage(other)}<span><strong>${esc(other.displayName || other.username || 'Reader')}</strong><small>${esc(item.lastMessage || 'Conversation started')}</small></span>${unread ? '<i class="unread-dot" aria-label="Unread messages"></i>' : ''}</button>`;
  }).join('') || '<p class="empty-note">No conversations yet. Find a public reader above to start one.</p>';
}

function messageStream(state) {
  return (state.platform?.messages || []).map(message => `<article class="message-bubble ${message.senderId === state.user.id ? 'mine' : ''}"><p>${esc(message.text)}</p><small>${timeLabel(message.createdAt)}${message.senderId === state.user.id ? ' · You' : ''}</small>${message.senderId !== state.user.id ? `<button class="text-button" data-report-message="${esc(message.id)}">Report</button>` : ''}</article>`).join('') || '<p class="empty-note">Say hello and start the conversation.</p>';
}

function messagesView(state) {
  const conversation = state.platform?.selectedConversation;
  const other = conversation?.otherProfile || {};
  const matches = state.platform?.messageReaders || [];
  return `<section class="platform-heading"><div><p class="eyebrow">PRIVATE READING ROOM</p><h1>Messages</h1><p>One-to-one conversations with readers you choose. Only the two participants can see a thread.</p></div></section><div class="messages-layout"><aside class="message-sidebar"><form id="message-search-form" class="message-search"><label>Start a conversation<input name="query" required minlength="2" placeholder="Find a reader by username"></label><button class="btn btn-primary">Find reader</button></form>${matches.length ? `<div class="message-reader-results">${matches.map(person => `<article class="message-reader-result">${cardImage(person)}<span><strong>${esc(person.displayName || person.username)}</strong><small>@${esc(person.username || 'reader')}</small></span><button class="btn btn-subtle" data-message-user="${esc(person.uid || person.id)}">Message</button></article>`).join('')}</div>` : ''}<h2>Your conversations</h2><div class="conversation-list">${conversationList(state)}</div></aside><section class="message-panel">${conversation ? `<header class="message-thread-head">${cardImage(other)}<div><h2>${esc(other.displayName || other.username || 'Reader')}</h2><small>@${esc(other.username || 'reader')}</small></div><button class="text-button" data-block="${esc(other.uid)}">Block</button></header><div class="message-stream" id="message-stream">${messageStream(state)}</div><form id="message-compose-form" class="message-compose"><label class="sr-only" for="message-text">Your message</label><textarea id="message-text" name="text" required maxlength="4000" rows="2" placeholder="Write a message…"></textarea><button class="btn btn-primary">Send</button></form>` : `<div class="message-empty"><img src="./mascots/curious.png" alt=""><h2>Choose a conversation</h2><p>Search for a public reader to begin a private thread.</p></div>`}${state.platform?.messagesError ? `<p class="message-error" role="status">${esc(state.platform.messagesError)}</p>` : ''}</section></div>`;
}

function refreshLiveMessages(state) {
  if (state.view !== 'messages') return;
  const list = document.querySelector('.conversation-list');
  if (list) list.innerHTML = conversationList(state);
  const stream = document.querySelector('#message-stream');
  if (stream) { stream.innerHTML = messageStream(state); stream.scrollTop = stream.scrollHeight; }
}

function profileView(state) {
  const profile = state.platform?.profile;
  if (!profile) return '<div class="empty-note">Loading profile…</div>';
  const own = profile.uid === state.user.id;
  const library = state.platform.profileLibrary || [];
  const stats = {
    anime: library.filter(item => item.media === 'anime' && item.status === 'completed').length,
    manhwa: library.filter(item => item.media === 'manhwa' && item.status === 'completed').length,
    reviews: library.filter(item => item.review).length
  };
  const banner = safeImageUrl(profile.banner);
  return `<section class="profile-hero" style="${banner ? `--profile-banner:url('${esc(banner)}')` : ''}"><div class="profile-main">${cardImage(profile)}<div><p class="eyebrow">AURELIS READER</p><h1>${esc(profile.displayName || profile.username)}</h1><p>@${esc(profile.username)}</p><span>${esc(profile.bio || 'Keeping track of the stories worth remembering.')}</span></div></div><div class="profile-actions">${own ? '<button class="btn btn-primary" id="profile-edit">Edit profile</button>' : `<button class="btn btn-primary" data-follow="${esc(profile.uid)}">${state.platform.followingIds?.has(profile.uid) ? 'Following' : 'Follow'}</button><button class="btn btn-glass" data-block="${esc(profile.uid)}">Block</button>`}</div></section><section class="profile-stat-grid"><div><strong>${Number(profile.followerCount || 0)}</strong><span>Followers</span></div><div><strong>${Number(profile.followingCount || 0)}</strong><span>Following</span></div><div><strong>${stats.anime}</strong><span>Anime completed</span></div><div><strong>${stats.manhwa}</strong><span>Manhwa completed</span></div><div><strong>${stats.reviews}</strong><span>Public reviews</span></div></section><div class="section-row"><div><h2>${own || profile.libraryPublic ? 'Public archive' : 'Featured favorites'}</h2><p>${profile.favoriteAnime ? `Anime favorite: ${esc(profile.favoriteAnime)}` : ''}${profile.favoriteAnime && profile.favoriteManhwa ? ' · ' : ''}${profile.favoriteManhwa ? `Manhwa favorite: ${esc(profile.favoriteManhwa)}` : ''}</p></div></div>${own || profile.libraryPublic ? `<div class="card-grid">${library.map(item => `<article class="public-title-card">${safeImageUrl(item.cover) ? `<img src="${esc(safeImageUrl(item.cover))}" alt="Cover for ${esc(item.title)}" loading="lazy">` : '<div class="public-title-placeholder">A</div>'}<div><span>${item.media === 'anime' ? 'ANIME' : 'MANHWA'} · ${esc(item.status)}</span><h3>${esc(item.title)}</h3>${item.rating != null ? `<strong>★ ${Number(item.rating).toFixed(1)} / 10</strong>` : ''}${item.review ? `<p>${item.review_spoiler ? '<span class="spoiler-label">Review contains spoilers</span>' : esc(item.review)}</p>` : ''}</div></article>`).join('') || '<p class="empty-note">No public titles yet.</p>'}</div>` : '<p class="empty-note">This reader keeps their library private.</p>'}`;
}

function notificationsView(state) {
  const items = state.platform?.notifications || [];
  const unread = items.filter(item => !item.read).length;
  return `<section class="platform-heading"><div><p class="eyebrow">YOUR COMMUNITY</p><h1>Notifications</h1><p>${unread ? `${unread} unread update${unread === 1 ? '' : 's'}` : 'You are all caught up.'}</p></div></section><div class="notification-list">${items.map(item => `<article class="notification-card ${item.read ? '' : 'unread'}">${cardImage({ username: item.actorName, displayName: item.actorName, avatar: item.actorAvatar })}<div><strong>${esc(item.actorName || 'A reader')}</strong><p>${item.type === 'follow' ? 'started following you.' : item.type === 'comment' ? `replied to your discussion “${esc(item.postTitle || 'your post')}”.` : item.type === 'announcement' ? `shared an announcement: ${esc(item.text || '')}` : 'sent you an update.'}</p><small>${dateLabel(item.createdAt)}</small></div>${!item.read ? `<button class="text-button" data-read-notification="${esc(item.id)}">Mark read</button>` : '<span class="read-mark">Read</span>'}</article>`).join('') || '<p class="empty-note">New follows, replies, and announcements will show up here.</p>'}</div>`;
}

function adminView(state) {
  if (!state.user.admin) {
    const eligible = String(state.user.email || '').toLowerCase() === 'aravraina09@gmail.com';
    return `<section class="platform-heading"><div><p class="eyebrow">RESTRICTED ACCESS</p><h1>Admin Control Center</h1><p>${eligible ? 'Initialize the verified designated administrator account.' : 'Administrator access is limited to the verified designated account.'}</p></div></section><div class="admin-gate"><span>⌘</span><h2>${eligible ? 'Administrator setup' : 'You do not have access'}</h2><p>${eligible ? 'The secure backend checks this account and applies the admin claim. The role never comes from a browser-side email check.' : 'Sign in using the designated administrator email to initialize or use the admin tools.'}</p>${eligible ? '<button class="btn btn-primary" id="initialize-admin">Initialize administrator role</button>' : ''}</div>`;
  }
  const overview = state.platform.adminOverview || {};
  return `<section class="platform-heading"><div><p class="eyebrow">PRIVILEGED OPERATIONS</p><h1>Admin Control Center</h1><p>Moderation and account tools. Every action is checked and recorded by the backend.</p></div><span class="admin-badge">ADMIN</span></section><div class="admin-stat-grid">${[['Users', overview.users], ['Active accounts', overview.activeUsers], ['Anime', overview.anime], ['Manhwa', overview.manhwa], ['Discussions', overview.posts], ['Comments', overview.comments], ['Pending reports', overview.pendingReports]].map(([label, value]) => `<div><strong>${Number(value || 0)}</strong><span>${label}</span></div>`).join('')}</div><section class="admin-console"><header><div><span class="console-indicator"></span><strong>Aurelis Admin Console</strong></div><span>Restricted · audited</span></header><div id="console-output" class="console-output"><p>Secure command gateway ready. Type <code>help</code> for supported operations.</p></div><form id="admin-command-form"><label for="admin-command-input">aurelis-admin$</label><input id="admin-command-input" name="command" autocomplete="off" spellcheck="false" placeholder="help"><button class="btn btn-primary">Run command</button></form></section><section class="admin-guides"><h2>Administrator workflows</h2><div class="admin-guide-grid"><article><h3>People</h3><p>Review accounts, apply account status, or remove data.</p><code>users · user &lt;name&gt; · ban &lt;name&gt;</code></article><article><h3>Discussions</h3><p>Inspect, lock, pin, or remove community content.</p><code>posts · post &lt;id&gt; · lockpost &lt;id&gt;</code></article><article><h3>Reports</h3><p>Inspect reports, dismiss them, or resolve with removal.</p><code>reports · report &lt;id&gt; · resolve &lt;id&gt; remove</code></article></div></section>`;
}

export function platformView(state) {
  if (state.platformError) return `<div class="library-empty"><div class="empty-mark">!</div><h2>This page could not load</h2><p>${esc(state.platformError)}</p><button class="btn btn-primary" data-retry-platform>Try again</button></div>`;
  switch (state.view) {
    case 'community': return communityView(state);
    case 'discover': return discoverView(state);
    case 'messages': return messagesView(state);
    case 'profile': return profileView(state);
    case 'notifications': return notificationsView(state);
    case 'admin': return adminView(state);
    default: return '';
  }
}

function renderPostResults(output, result) {
  if (result.posts) output.innerHTML = result.posts.map(item => `<p><span>post</span> ${esc(item.id)} · ${esc(item.title)} <small>@${esc(item.authorName)}</small></p>`).join('') || '<p>No discussions yet.</p>';
  else if (result.users) output.innerHTML = result.users.map(item => `<p><span>user</span> ${esc(item.username || item.displayName)} · ${esc(item.email)} · ${esc(item.status)}</p>`).join('') || '<p>No accounts matched.</p>';
  else if (result.reports) output.innerHTML = result.reports.map(item => `<p><span>report</span> ${esc(item.id)} · ${esc(item.contentType)} · ${esc(item.reason)}</p>`).join('') || '<p>No pending reports.</p>';
  else if (result.report) output.innerHTML = `<p><span>report</span> ${esc(result.report.id)} · ${esc(result.report.contentType)} · ${esc(result.report.reason)} · ${esc(result.report.detail || 'No extra details')}</p><pre>${esc(JSON.stringify(result.content || {}, null, 2))}</pre>`;
  else if (result.post) output.innerHTML = `<p><span>post</span> ${esc(result.post.id)} · ${esc(result.post.title)} <small>@${esc(result.post.authorName)}</small></p><pre>${esc(result.post.body)}</pre>`;
  else output.innerHTML = `<pre>${esc(JSON.stringify(result, null, 2))}</pre>`;
}

export async function handlePlatformClick(event, state, refresh, toast) {
  const conversation = event.target.closest('[data-conversation]');
  if (conversation) {
    state.platform.activeConversationId = conversation.dataset.conversation;
    state.platform.messagesError = '';
    try { await refresh(); } catch (error) { toast(error.message); }
    return true;
  }
  const messageUser = event.target.closest('[data-message-user]');
  if (messageUser) {
    try {
      const result = await api('/api/messages/conversations', { method: 'POST', body: JSON.stringify({ targetId: messageUser.dataset.messageUser }) });
      state.platform.activeConversationId = result.conversation.id;
      state.platform.messageReaders = [];
      await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  const reportMessage = event.target.closest('[data-report-message]');
  if (reportMessage) {
    const reason = prompt('Reason: inappropriate, spam, harassment, impersonation, or other', 'inappropriate');
    if (!reason) return true;
    try {
      await api('/api/community/report', { method: 'POST', body: JSON.stringify({ contentType: 'message', contentId: reportMessage.dataset.reportMessage, postId: state.platform.activeConversationId, reason: reason.trim().toLowerCase() }) });
      toast('Message report sent to moderators');
    } catch (error) { toast(error.message); }
    return true;
  }
  const follow = event.target.closest('[data-follow]');
  if (follow) {
    try { const result = await api('/api/social/follow', { method: 'POST', body: JSON.stringify({ targetId: follow.dataset.follow }) }); toast(result.following ? 'Following reader' : 'Unfollowed reader'); await refresh(); }
    catch (error) { toast(error.message); }
    return true;
  }
  const block = event.target.closest('[data-block]');
  if (block) {
    if (!confirm('Block this reader? Their activity and interactions with you will be restricted.')) return true;
    try { await api('/api/social/block', { method: 'POST', body: JSON.stringify({ targetId: block.dataset.block }) }); toast('Block setting updated'); await refresh(); }
    catch (error) { toast(error.message); }
    return true;
  }
  const postButton = event.target.closest('[data-post]');
  if (postButton) {
    try { state.selectedPost = await api(`/api/community/posts/${encodeURIComponent(postButton.dataset.post)}`); await refresh(false); }
    catch (error) { toast(error.message); }
    return true;
  }
  if (event.target.closest('[data-clear-post]')) { state.selectedPost = null; await refresh(false); return true; }
  const reply = event.target.closest('[data-reply-comment]');
  if (reply) { document.querySelector('#comment-form [name="parentId"]').value = reply.dataset.replyComment; document.querySelector('#comment-form [name="text"]').focus(); return true; }
  const reaction = event.target.closest('[data-react]');
  if (reaction) {
    try { await api('/api/community/react', { method: 'POST', body: JSON.stringify({ postId: reaction.dataset.react, reaction: reaction.dataset.reaction }) }); await refresh(); }
    catch (error) { toast(error.message); }
    return true;
  }
  const report = event.target.closest('[data-report]');
  if (report) {
    const reason = prompt('Reason: inappropriate, spam, harassment, impersonation, or other', 'inappropriate');
    if (!reason) return true;
    try { await api('/api/community/report', { method: 'POST', body: JSON.stringify({ contentType: report.dataset.report, contentId: report.dataset.id, postId: state.selectedPost?.post?.id || '', reason: reason.trim().toLowerCase() }) }); toast('Report sent to moderators'); }
    catch (error) { toast(error.message); }
    return true;
  }
  const category = event.target.closest('[data-community-category]');
  if (category) { state.communityCategory = category.dataset.communityCategory; await refresh(); return true; }
  const profile = event.target.closest('[data-open-profile]');
  if (profile) { state.profileId = profile.dataset.openProfile; state.view = 'profile'; await refresh(); return true; }
  if (event.target.closest('#profile-edit')) { document.querySelector('#settings-open').click(); return true; }
  const read = event.target.closest('[data-read-notification]');
  if (read) {
    try { await api(`/api/social/notifications/${encodeURIComponent(read.dataset.readNotification)}`, { method: 'PATCH', body: JSON.stringify({ read: true }) }); await refresh(); }
    catch (error) { toast(error.message); }
    return true;
  }
  if (event.target.closest('#initialize-admin')) {
    try { await api('/api/admin/initialize', { method: 'POST', body: '{}' }); await refresh(); toast('Administrator access is ready.'); }
    catch (error) { toast(error.message); }
    return true;
  }
  return false;
}

export async function handlePlatformSubmit(event, state, refresh, toast) {
  const form = event.target;
  if (form.id === 'message-search-form') {
    event.preventDefault();
    const query = String(new FormData(form).get('query') || '').trim();
    try {
      const result = await api(`/api/profiles?q=${encodeURIComponent(query)}`);
      state.platform.messageReaders = result.profiles.filter(item => item.uid !== state.user.id);
      if (!state.platform.messageReaders.length) toast('No public readers matched that search.');
      await refresh(false);
    } catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'message-compose-form') {
    event.preventDefault();
    const text = String(new FormData(form).get('text') || '').trim();
    if (!text || !state.platform.activeConversationId) return true;
    try {
      await api(`/api/messages/conversations/${encodeURIComponent(state.platform.activeConversationId)}`, { method: 'POST', body: JSON.stringify({ text }) });
      form.reset();
      toast('Message sent');
      await refresh(false);
    } catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'post-form') {
    event.preventDefault(); const values = new FormData(form);
    try {
      await api('/api/community/posts', { method: 'POST', body: JSON.stringify({ title: values.get('title'), category: values.get('category'), seriesTitle: values.get('seriesTitle'), body: values.get('body'), spoiler: values.has('spoiler') }) });
      toast('Discussion published'); await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'comment-form') {
    event.preventDefault(); const values = new FormData(form);
    try { await api('/api/community/comment', { method: 'POST', body: JSON.stringify({ postId: state.selectedPost.post.id, parentId: values.get('parentId'), text: values.get('text'), spoiler: values.has('spoiler') }) }); toast('Reply posted'); state.selectedPost = await api(`/api/community/posts/${encodeURIComponent(state.selectedPost.post.id)}`); await refresh(false); }
    catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'discover-form') {
    event.preventDefault(); state.discoverQuery = new FormData(form).get('query') || ''; await refresh(); return true;
  }
  if (form.id === 'admin-command-form') {
    event.preventDefault(); const input = form.elements.command; const line = input.value.trim(); if (!line) return true;
    const [command, ...args] = line.split(/\s+/); const target = args.join(' '); const output = document.querySelector('#console-output');
    if (command === 'clear') { output.innerHTML = ''; input.value = ''; return true; }
    if (command === 'help') { output.insertAdjacentHTML('beforeend', '<p>help · stats · users [query] · user &lt;name&gt; · suspend &lt;name&gt; · ban &lt;name&gt; · unban &lt;name&gt; · deleteuser &lt;name&gt; · posts · post &lt;id&gt; · deletepost &lt;id&gt; · deletecomment &lt;postId/commentId&gt; · lockpost &lt;id&gt; · pinpost &lt;id&gt; · reports · report &lt;id&gt; · dismissreport &lt;id&gt; · resolve &lt;id&gt; [remove] · announcement &lt;text&gt; · clear</p>'); input.value = ''; return true; }
    const commands = { stats: ['overview', ''], users: ['users', target], user: ['user', target], suspend: ['setAccountStatus', target, { status: 'suspended' }], ban: ['setAccountStatus', target, { status: 'banned' }], unban: ['setAccountStatus', target, { status: 'active' }], grantadmin: ['setAdmin', target, { grant: true }], revokeadmin: ['setAdmin', target, { grant: false }], deleteuser: ['deleteUser', target], posts: ['posts', ''], post: ['post', args[0] || ''], deletepost: ['deletePost', target], deletecomment: ['deleteComment', target], lockpost: ['moderatePost', target, { mode: 'lock' }], unlockpost: ['moderatePost', target, { mode: 'unlock' }], pinpost: ['moderatePost', target, { mode: 'pin' }], unpinpost: ['moderatePost', target, { mode: 'unpin' }], reports: ['reports', ''], report: ['report', args[0] || ''], dismissreport: ['dismissReport', target], resolve: ['resolveReport', args[0] || '', { remove: args.includes('remove'), resolution: args.includes('remove') ? 'Removed during review' : 'Reviewed and retained' }], announcement: ['announcement', '', { message: target }] };
    const item = commands[command];
    if (!item) { output.insertAdjacentHTML('beforeend', `<p class="console-error">Unknown command “${esc(command)}”. Type help.</p>`); input.value = ''; return true; }
    if (!target && ['user', 'suspend', 'ban', 'unban', 'grantadmin', 'revokeadmin', 'deleteuser', 'post', 'deletepost', 'deletecomment', 'lockpost', 'unlockpost', 'pinpost', 'unpinpost', 'report', 'dismissreport', 'resolve'].includes(command)) { output.insertAdjacentHTML('beforeend', `<p class="console-error">${esc(command)} needs an argument.</p>`); input.value = ''; return true; }
    const destructive = ['suspend', 'ban', 'unban', 'grantadmin', 'revokeadmin', 'deleteuser', 'deletepost', 'deletecomment', 'lockpost', 'unlockpost', 'pinpost', 'unpinpost', 'dismissreport', 'resolve'].includes(command);
    if (destructive && !confirm(`Confirm admin command: ${line}?`)) { input.value = ''; return true; }
    output.insertAdjacentHTML('beforeend', `<p><span>›</span> ${esc(line)}</p>`);
    try { const result = await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: item[0], target: item[1], payload: item[2] || {} }) }); renderPostResults(output, result); }
    catch (error) { output.insertAdjacentHTML('beforeend', `<p class="console-error">${esc(error.message)}</p>`); }
    input.value = ''; output.scrollTop = output.scrollHeight; return true;
  }
  return false;
}

export function handlePlatformChange(event, state, refresh) {
  if (event.target.id === 'community-sort') { state.communitySort = event.target.value; refresh(); return true; }
  return false;
}
