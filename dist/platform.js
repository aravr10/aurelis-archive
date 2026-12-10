import { api, watchConversationMessages, watchConversations } from './backend.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const safeImageUrl = value => {
  try {
    const url = new URL(String(value || ''), window.location.href);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
};
const categories = [
  ['all', 'All discussions'],
  ['anime', 'Anime'],
  ['manhwa', 'Manhwa'],
  ['recommendations', 'Recommendations'],
  ['theories', 'Theories'],
  ['reviews', 'Reviews'],
  ['general', 'General']
];
const cardImage = p => safeImageUrl(p.avatar)
  ? `<img class="social-avatar" src="${esc(safeImageUrl(p.avatar))}" alt="">`
  : `<span class="social-avatar social-avatar-empty">${esc((p.displayName || p.username || 'R')[0].toUpperCase())}</span>`;
const categoryName = value => categories.find(item => item[0] === value)?.[1] || 'General';
const dateLabel = value => value ? new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'Just now';
const timeLabel = value => {
  const date = value?.toDate ? value.toDate() : new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? 'Just now' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

let conversationListUnsubscribe = null;
let messagesUnsubscribe = null;
let listeningToConversation = '';

export function isConversationUnread(conversation, uid) {
  if (!conversation || !uid) return false;
  if (!conversation.lastMessage || conversation.lastSenderId === uid) return false;
  const updatedMs = conversation.updatedAt?.toMillis?.() || new Date(conversation.updatedAt || 0).getTime() || 0;
  const readMs = conversation.lastReadAt?.[uid]?.toMillis?.() || new Date(conversation.lastReadAt?.[uid] || 0).getTime() || 0;
  return updatedMs > readMs;
}

export function updateMessagesUnreadBadge(state) {
  const badge = document.querySelector('#messages-unread-count');
  if (!badge || !state?.user) return;
  const unreadCount = (state.platform?.conversations || []).filter(c => isConversationUnread(c, state.user.id)).length;
  badge.textContent = unreadCount;
  badge.classList.toggle('hidden', unreadCount === 0);
}

export async function loadPlatformView(view, state) {
  state.platform ||= {};
  if (view !== 'messages') {
    conversationListUnsubscribe?.(); conversationListUnsubscribe = null;
    messagesUnsubscribe?.(); messagesUnsubscribe = null; listeningToConversation = '';
  }
  if (view === 'community') {
    state.platform.communityLoading = true;
    const [feedRes, annRes] = await Promise.allSettled([
      api(`/api/community/posts?category=${encodeURIComponent(state.communityCategory || 'all')}&sort=${encodeURIComponent(state.communitySort || 'newest')}`),
      api('/api/community/announcements')
    ]);
    state.platform.communityLoading = false;
    state.platform.communityPostsError = feedRes.status === 'rejected' ? feedRes.reason?.message || 'Could not load discussions.' : '';
    state.platform.posts = feedRes.status === 'fulfilled' ? (feedRes.value.posts || []) : [];
    state.platform.announcements = annRes.status === 'fulfilled' ? (annRes.value.announcements || []) : [];
  } else if (view === 'discover') {
    const preferredGenres = media => {
      const ranked = state.entries.filter(item => item.media === media && (Number(item.rating) >= 7 || item.favorite || item.status === 'completed'));
      const counts = ranked.flatMap(item => item.genres || []).reduce((all, genre) => {
        all[genre] = (all[genre] || 0) + 1;
        return all;
      }, {});
      return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([genre]) => genre);
    };
    const pickSeedId = media => {
      const seed = state.entries
        .filter(item => item.media === media && /^\d+$/.test(String(item.external_id || '')) && (item.favorite || Number(item.rating) >= 8 || item.status === 'completed'))
        .sort((a, b) => Number(b.favorite) - Number(a.favorite) || (Number(b.rating) || 0) - (Number(a.rating) || 0))[0];
      return seed?.external_id || '';
    };
    const animeGenres = preferredGenres('anime');
    const manhwaGenres = preferredGenres('manhwa');
    const animeSeed = pickSeedId('anime');
    const manhwaSeed = pickSeedId('manhwa');

    const results = await Promise.allSettled([
      api(`/api/profiles?q=${encodeURIComponent(state.discoverQuery || '')}`),
      api(`/api/social/following?uid=${encodeURIComponent(state.user.id)}`),
      api('/api/social/activity'),
      api(`/api/discover?media=anime${animeGenres.map(g => `&genre=${encodeURIComponent(g)}`).join('')}${animeSeed ? `&seed=${encodeURIComponent(animeSeed)}` : ''}`),
      api(`/api/discover?media=manhwa${manhwaGenres.map(g => `&genre=${encodeURIComponent(g)}`).join('')}${manhwaSeed ? `&seed=${encodeURIComponent(manhwaSeed)}` : ''}`),
      api('/api/community/manhwa-ratings')
    ]);
    const [people, follow, activity, anime, manhwa, ratings] = results.map(result => result.status === 'fulfilled' ? result.value : null);
    state.platform.profiles = people?.profiles || [];
    state.platform.followingIds = new Set((follow?.profiles || []).map(item => item.uid || item.id));
    state.platform.activity = activity?.activity || [];
    state.platform.recommendations = { anime: anime || null, manhwa: manhwa || null };
    state.platform.manhwaRatings = ratings?.rankings || [];
    state.platform.manhwaRatingsMeta = ratings ? { priorMean: ratings.priorMean || 0, minimumVotes: ratings.minimumVotes || 5 } : null;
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
    state.notifications = result.notifications;
  } else if (view === 'admin') {
    const user = await api('/api/admin/identity');
    state.user.admin = user.admin === true;
    state.platform.adminTab ||= 'overview';
    if (state.user.admin) {
      state.platform.adminOverview = await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'overview' }) });
    } else {
      state.platform.adminOverview = null;
    }
  } else if (view === 'messages') {
    const result = await api('/api/messages/conversations');
    state.platform.conversations = result.conversations;
    state.platform.messageReaders ||= [];
    updateMessagesUnreadBadge(state);
    if (conversationListUnsubscribe) conversationListUnsubscribe();
    conversationListUnsubscribe = watchConversations(state.user.id, (conversations, error) => {
      if (error) { state.platform.messagesError = error.message; return; }
      const previous = new Map((state.platform.conversations || []).map(item => [item.id, item.otherProfile]));
      state.platform.conversations = conversations.map(item => ({
        ...item,
        otherProfile: item.otherProfile?.username && item.otherProfile.username !== 'Reader' ? item.otherProfile : (previous.get(item.id) || item.otherProfile)
      }));
      if (state.platform.activeConversationId && !conversations.some(item => item.id === state.platform.activeConversationId)) {
        state.platform.activeConversationId = '';
      }
      updateMessagesUnreadBadge(state);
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
  const uid = person.uid || person.id;
  const following = state.platform?.followingIds?.has(uid);
  const stats = person.stats || {};
  const genres = Array.isArray(person.favoriteGenres) ? person.favoriteGenres.slice(0, 3) : [];
  const topRated = Array.isArray(person.topRated) ? person.topRated.slice(0, 2) : [];
  return `<article class="person-card person-card-rich">
    <div class="person-card-top">
      ${cardImage(person)}
      <div class="person-copy">
        <button class="person-name" data-open-profile="${esc(uid)}">${esc(person.displayName || person.username || 'Reader')}</button>
        <span>@${esc(person.username || 'reader')}</span>
        <p>${esc(person.bio || 'Collecting stories, one page at a time.')}</p>
      </div>
      <div class="person-actions">
        <button class="btn ${following ? 'btn-glass' : 'btn-primary'}" data-follow="${esc(uid)}">${following ? 'Following' : 'Follow'}</button>
        ${uid !== state.user.id ? `<button class="btn btn-subtle" data-message-user="${esc(uid)}">Message</button><button class="text-button" data-block="${esc(uid)}">Block</button>` : ''}
      </div>
    </div>
    <div class="person-metrics">
      <span><strong>${Number(stats.animeCompleted || 0)}</strong> anime completed</span>
      <span><strong>${Number(stats.manhwaCompleted || 0)}</strong> manhwa completed</span>
      <span><strong>${Number(stats.chaptersRead || 0)}</strong> ch. read</span>
      <span><strong>${Number(person.followerCount || 0)}</strong> followers</span>
    </div>
    ${genres.length || topRated.length ? `<div class="person-highlights">
      ${genres.map(g => `<span class="detail-tag">${esc(g)}</span>`).join('')}
      ${topRated.map(t => `<span class="person-top-title">★ ${Number(t.rating).toFixed(1)} ${esc(t.title)}</span>`).join('')}
    </div>` : ''}
  </article>`;
}

function discussionCard(post, currentUid) {
  const isOwner = post.authorId === currentUid;
  return `<article class="discussion-card">
    <div class="discussion-head">
      ${cardImage({ displayName: post.authorName, username: post.authorName, avatar: post.authorAvatar })}
      <div>
        <button class="person-name" data-open-profile="${esc(post.authorId)}">${esc(post.authorName || 'Reader')}</button>
        <span>${dateLabel(post.createdAt)} · ${categoryName(post.category)}${post.locked ? ' · Locked' : ''}</span>
      </div>
      ${post.pinned ? '<span class="discussion-pinned">Pinned</span>' : ''}
    </div>
    ${post.seriesTitle ? `<span class="discussion-series">${esc(post.seriesTitle)}</span>` : ''}
    <button class="discussion-title" data-post="${esc(post.id)}">${esc(post.title)}</button>
    ${post.spoiler ? `<span class="spoiler-label">Contains spoilers</span><details class="spoiler"><summary>Reveal discussion</summary><p>${esc(post.body)}</p></details>` : `<p>${esc(post.body)}</p>`}
    <div class="discussion-actions">
      <button data-react="${esc(post.id)}" data-reaction="like">↑ ${Number(post.likeCount || 0)}</button>
      <button data-react="${esc(post.id)}" data-reaction="dislike">↓ ${Number(post.dislikeCount || 0)}</button>
      <button data-post="${esc(post.id)}">${Number(post.commentCount || 0)} replies</button>
      ${isOwner ? `<button data-delete-own-post="${esc(post.id)}" class="danger">Delete</button>` : `<button data-report="post" data-id="${esc(post.id)}">Report</button>`}
    </div>
  </article>`;
}

function discussionDetail(selected, currentUid) {
  const post = selected.post;
  const comments = selected.comments || [];
  return `<button class="back-link" data-clear-post>← Back to ${categoryName(post.category)}</button>
    ${discussionCard(post, currentUid)}
    <section class="comment-section">
      <h2>Discussion (${comments.length})</h2>
      ${comments.map(comment => `<article class="comment-card" style="--comment-depth:${comment.parentId ? 1 : 0}">
        ${cardImage({ displayName: comment.authorName, username: comment.authorName, avatar: comment.authorAvatar })}
        <div>
          <strong>${esc(comment.authorName || 'Reader')}</strong>
          <span>${dateLabel(comment.createdAt)}</span>
          <p>${comment.spoiler ? `<details class="spoiler"><summary>Reveal spoiler</summary>${esc(comment.text)}</details>` : esc(comment.text)}</p>
          ${!post.locked ? `<button class="text-button" data-reply-comment="${esc(comment.id)}">Reply</button>` : ''}
          ${comment.authorId === currentUid
            ? `<button class="text-button danger" data-delete-own-comment="${esc(post.id)}/${esc(comment.id)}">Delete</button>`
            : `<button class="text-button danger" data-report="comment" data-id="${esc(comment.id)}">Report</button>`}
        </div>
      </article>`).join('') || '<p class="empty-note">Start the conversation.</p>'}
      ${post.locked
        ? '<p class="empty-note">This discussion has been locked by an administrator.</p>'
        : `<form id="comment-form" class="community-form">
            <input type="hidden" name="parentId">
            <label>Your reply<textarea name="text" required maxlength="3000" placeholder="Add a thoughtful reply…"></textarea></label>
            <label class="check-row"><input type="checkbox" name="spoiler"> Contains spoilers</label>
            <button class="btn btn-primary">Post reply</button>
          </form>`}
    </section>`;
}

function communityView(state) {
  const p = state.platform || {};
  const activeCat = state.communityCategory || 'all';
  const searchTerm = String(state.communitySearch || '').trim().toLowerCase();
  const posts = (p.posts || []).filter(post => {
    if (!searchTerm) return true;
    return `${post.title || ''} ${post.body || ''} ${post.seriesTitle || ''} ${post.authorName || ''}`.toLowerCase().includes(searchTerm);
  });

  const feedBody = p.communityLoading
    ? '<div class="search-loading"><span></span><span></span><span></span></div>'
    : p.communityPostsError
      ? `<div class="library-empty"><img class="mascot-inline" src="./mascots/serious.png" alt=""><h3>Discussions could not load</h3><p>${esc(p.communityPostsError)}</p><button class="btn btn-primary" data-retry-platform>Retry</button></div>`
      : posts.length
        ? `<div class="discussion-list">${posts.map(post => discussionCard(post, state.user.id)).join('')}</div>`
        : `<div class="library-empty"><img class="mascot-inline" src="./mascots/sleepy.png" alt=""><h3>No discussions in ${esc(categoryName(activeCat))}</h3><p>${searchTerm ? 'Try clearing your discussion search.' : 'Start a conversation in this tab to kick things off.'}</p></div>`;

  const postBody = state.selectedPost
    ? discussionDetail(state.selectedPost, state.user.id)
    : `<section class="community-composer">
        <div>
          <p class="eyebrow">YOUR COMMUNITY</p>
          <h2>Start a discussion</h2>
          <p>Share a theory, recommendation, or review with other readers.</p>
        </div>
        <form id="post-form" class="community-form">
          <label>Post title<input name="title" required maxlength="180" placeholder="What have you been thinking about?"></label>
          <div class="form-two">
            <label>Category<select name="category">${categories.slice(1).map(([id, label]) => `<option value="${id}" ${activeCat === id ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
            <label>Series, optional<input name="seriesTitle" maxlength="200" placeholder="Attach a title"></label>
          </div>
          <label>Discussion<textarea name="body" required minlength="5" maxlength="8000" placeholder="Add context and invite others in…"></textarea></label>
          <label class="check-row"><input type="checkbox" name="spoiler"> Contains spoilers</label>
          <button class="btn btn-primary">Publish discussion</button>
        </form>
      </section>
      <div class="announcement-stack">${(p.announcements || []).map(item => `<article class="announcement-card"><span>✦ ANNOUNCEMENT</span><strong>${esc(item.text)}</strong><small>${dateLabel(item.createdAt)}</small></article>`).join('')}</div>
      <div class="feed-controls">
        <div class="category-pills" role="tablist" aria-label="Community categories">
          ${categories.map(([id, label]) => `<button type="button" role="tab" aria-selected="${activeCat === id}" class="${activeCat === id ? 'selected' : ''}" data-community-category="${id}">${label}</button>`).join('')}
        </div>
        <div class="feed-right-controls">
          <input id="community-search" class="select-control" type="search" value="${esc(state.communitySearch || '')}" placeholder="Filter discussions…">
          <select id="community-sort" aria-label="Sort discussions">
            <option value="newest" ${(state.communitySort || 'newest') === 'newest' ? 'selected' : ''}>Newest</option>
            <option value="popular" ${state.communitySort === 'popular' ? 'selected' : ''}>Most liked</option>
            <option value="trending" ${state.communitySort === 'trending' ? 'selected' : ''}>Trending</option>
          </select>
        </div>
      </div>
      ${feedBody}`;

  return `<section class="platform-heading"><div><p class="eyebrow">THE READING ROOM</p><h1>Community</h1><p>Talk through the stories that stay with you.</p></div><span class="platform-count">${posts.length} ${posts.length === 1 ? 'discussion' : 'discussions'}</span></section>${postBody}`;
}

function discoverCardHtml(item, libraryIds) {
  const alreadySaved = libraryIds.has(String(item.external_id));
  return `<article class="discover-title-card">
    ${safeImageUrl(item.cover) ? `<img src="${esc(safeImageUrl(item.cover))}" alt="Cover for ${esc(item.title)}" loading="lazy">` : '<div class="public-title-placeholder">A</div>'}
    <div>
      <span>${esc((item.genres || []).slice(0, 2).join(' · ') || (item.media === 'anime' ? 'Anime' : 'Manhwa'))}${item.year ? ` · ${item.year}` : ''}</span>
      <h3>${esc(item.title)}</h3>
      ${item.external_rating != null ? `<strong>AniList score ${Number(item.external_rating).toFixed(1)} / 10</strong>` : '<small class="muted-meta">External catalog</small>'}
      <button class="btn btn-subtle" data-add-discover="${esc(item.external_id)}" data-discover-media="${esc(item.media)}" ${alreadySaved ? 'disabled' : ''}>${alreadySaved ? 'In library' : '＋ Add to library'}</button>
    </div>
  </article>`;
}

function discoverView(state) {
  const p = state.platform || {};
  const people = p.profiles || [];
  const activity = p.activity || [];
  const recommendations = p.recommendations || {};
  const libraryIds = new Set(state.entries.map(item => String(item.external_id || '')).filter(Boolean));
  const tab = state.discoverTab || 'all';
  const genreFilter = state.discoverGenre || 'all';

  const filterList = list => {
    const items = (list || []).filter(item => !libraryIds.has(String(item.external_id || '')) || tab !== 'for-you');
    return genreFilter === 'all' ? items : items.filter(item => (item.genres || []).includes(genreFilter));
  };

  const allDiscoverItems = ['anime', 'manhwa'].flatMap(media => {
    const r = recommendations[media] || {};
    return [...(r.matched || []), ...(r.similar || []), ...(r.trending || []), ...(r.popular || []), ...(r.topRated || []), ...(r.recent || []), ...(r.hiddenGems || [])];
  });
  const availableGenres = [...new Set(allDiscoverItems.flatMap(item => item.genres || []))].sort();

  const shelfBlock = (heading, note, items, errorIndex) => {
    const list = filterList(items).slice(0, 8);
    return `<section class="shelf-section discover-shelf">
      <div class="section-row"><div><h2>${heading}</h2><p>${note}</p></div></div>
      ${list.length
        ? `<div class="discover-title-grid">${list.map(item => discoverCardHtml(item, libraryIds)).join('')}</div>`
        : `<p class="empty-note">${p.discoverErrors?.includes(errorIndex) ? 'External recommendations are temporarily unavailable. Check your connection and retry.' : 'No matching titles for this filter yet.'}</p>`}
    </section>`;
  };

  const anime = recommendations.anime || {};
  const manhwa = recommendations.manhwa || {};
  const animePersonalized = [...new Map([...(anime.similar || []), ...(anime.matched || [])].map(i => [String(i.external_id), i])).values()];
  const manhwaPersonalized = [...new Map([...(manhwa.similar || []), ...(manhwa.matched || [])].map(i => [String(i.external_id), i])).values()];

  const animeSections = (tab === 'all' || tab === 'anime') ? `
    ${shelfBlock('Anime recommended for you', anime.similarToTitle ? `Matched to your favorite genres & similar to ${esc(anime.similarToTitle)}.` : 'Matched to your favorite anime genres and top-rated entries.', animePersonalized, 3)}
    ${shelfBlock('Trending anime', 'What anime viewers are watching right now.', anime.trending, 3)}
    ${shelfBlock('Popular anime', 'Widely followed anime across seasons.', anime.popular, 3)}
    ${shelfBlock('Highly rated & hidden gems (Anime)', 'Critically acclaimed anime and under-the-radar picks.', [...(anime.topRated || []), ...(anime.hiddenGems || [])], 3)}
    ${shelfBlock('Recently released anime', 'New and currently airing anime series.', anime.recent, 3)}
  ` : '';

  const manhwaSections = (tab === 'all' || tab === 'manhwa') ? `
    ${shelfBlock('Manhwa & manga recommended for you', manhwa.similarToTitle ? `Matched to your favorite genres & similar to ${esc(manhwa.similarToTitle)}.` : 'Matched to your favorite manhwa genres and ratings.', manhwaPersonalized, 4)}
    ${shelfBlock('Trending manhwa & manga', 'Series gaining momentum with readers.', manhwa.trending, 4)}
    ${shelfBlock('Popular manhwa & manga', 'Most widely read comics and webtoons.', manhwa.popular, 4)}
    ${shelfBlock('Highly rated & hidden gems (Manhwa)', 'Top-scored series and lesser-known gems.', [...(manhwa.topRated || []), ...(manhwa.hiddenGems || [])], 4)}
    ${shelfBlock('Recently released manhwa & manga', 'New and ongoing serializations.', manhwa.recent, 4)}
  ` : '';

  const rankings = p.manhwaRatings || [];
  const ratingGenres = [...new Set(rankings.flatMap(item => item.genres || []))].sort();
  const visibleRankings = rankings
    .filter(item => !p.ratingGenre || p.ratingGenre === 'all' || (item.genres || []).includes(p.ratingGenre))
    .sort((a, b) => p.ratingSort === 'average'
      ? b.averageRating - a.averageRating
      : p.ratingSort === 'count'
        ? b.ratingCount - a.ratingCount
        : b.weightedRating - a.weightedRating);

  const ratingMeta = p.manhwaRatingsMeta;
  const ratingShelf = (tab === 'all' || tab === 'ratings') ? `<section class="shelf-section global-ratings">
    <div class="section-row">
      <div>
        <h2>Global manhwa ratings</h2>
        <p>Bayesian weighted community scores: <code>(v / (v + m)) × R + (m / (v + m)) × C</code>${ratingMeta ? ` (m = ${ratingMeta.minimumVotes}, C = ${Number(ratingMeta.priorMean).toFixed(2)})` : ''}. Calculated strictly from genuine Aurelis public-library user ratings — separate from external API scores.</p>
      </div>
    </div>
    <div class="rating-controls">
      <label>Genre<select id="global-rating-genre"><option value="all">All genres</option>${ratingGenres.map(genre => `<option value="${esc(genre)}" ${p.ratingGenre === genre ? 'selected' : ''}>${esc(genre)}</option>`).join('')}</select></label>
      <label>Sort by<select id="global-rating-sort">
        <option value="weighted" ${!p.ratingSort || p.ratingSort === 'weighted' ? 'selected' : ''}>Weighted rating</option>
        <option value="count" ${p.ratingSort === 'count' ? 'selected' : ''}>Number of ratings</option>
        <option value="average" ${p.ratingSort === 'average' ? 'selected' : ''}>Average rating</option>
      </select></label>
    </div>
    ${visibleRankings.length ? `<div class="rating-rank-list">${visibleRankings.map((item, index) => `<article class="rating-rank-card">
      ${safeImageUrl(item.cover) ? `<img src="${esc(safeImageUrl(item.cover))}" alt="Cover for ${esc(item.title)}" loading="lazy">` : '<div class="public-title-placeholder">A</div>'}
      <strong class="rank-number">#${index + 1}</strong>
      <div><h3>${esc(item.title)}</h3><p>${(item.genres || []).slice(0, 3).map(esc).join(' · ') || 'Manhwa'}</p></div>
      <div class="rank-score"><strong>${Number(item.weightedRating).toFixed(2)}</strong><small>weighted</small></div>
      <div class="rank-score"><strong>${Number(item.averageRating).toFixed(2)}</strong><small>avg · ${Number(item.ratingCount)} ${Number(item.ratingCount) === 1 ? 'rating' : 'ratings'}</small></div>
    </article>`).join('')}</div>` : `<div class="library-empty"><img class="mascot-inline" src="./mascots/curious.png" alt=""><h3>No public manhwa ratings yet</h3><p>${p.manhwaRatingsUnavailable ? 'Rankings could not be loaded right now.' : 'When readers rate manhwa with public libraries enabled, genuine community rankings appear here.'}</p></div>`}
  </section>` : '';

  const readerSort = state.readerSort || 'activity';
  const sortedPeople = [...people].sort((a, b) => {
    const sa = a.stats || {};
    const sb = b.stats || {};
    if (readerSort === 'completed') return (sb.totalCompleted || 0) - (sa.totalCompleted || 0);
    if (readerSort === 'followers') return (b.followerCount || 0) - (a.followerCount || 0);
    return ((sb.chaptersRead || 0) + (sb.totalCompleted || 0) * 10) - ((sa.chaptersRead || 0) + (sa.totalCompleted || 0) * 10);
  });

  const readersSection = (tab === 'all' || tab === 'readers') ? `
    <form id="discover-form" class="discover-search">
      <input name="query" value="${esc(state.discoverQuery || '')}" placeholder="Search public readers by username, display name, or bio">
      <select id="discover-reader-sort" aria-label="Sort readers">
        <option value="activity" ${readerSort === 'activity' ? 'selected' : ''}>Sort: Reading activity</option>
        <option value="completed" ${readerSort === 'completed' ? 'selected' : ''}>Sort: Most completed</option>
        <option value="followers" ${readerSort === 'followers' ? 'selected' : ''}>Sort: Most followers</option>
      </select>
      <button class="btn btn-primary">Search readers</button>
    </form>
    <div class="platform-columns">
      <section>
        <div class="section-row"><div><h2>Top readers &amp; community discovery</h2><p>Public profiles ordered by genuine reading activity and library stats.</p></div></div>
        <div class="people-list">${sortedPeople.map(person => personCard(person, state)).join('') || '<p class="empty-note">No public readers matched your search yet.</p>'}</div>
      </section>
      <aside class="activity-panel">
        <h2>From your circle</h2>
        <p>Recent public activity from readers you follow.</p>
        ${activity.map(item => `<article class="activity-item"><span>${item.type === 'post' ? '✦' : '↗'}</span><div><strong>${esc(item.username || 'Reader')}</strong><p>${item.type === 'post' ? 'started a discussion' : `updated ${esc(item.title || 'their archive')}`}</p><small>${dateLabel(item.createdAt)}</small></div></article>`).join('') || '<p class="empty-note">Follow a reader and their public activity will appear here.</p>'}
      </aside>
    </div>` : '';

  return `<section class="platform-heading discover-heading">
    <div><p class="eyebrow">YOUR NEXT CHAPTER</p><h1>Discover</h1><p>Personalized picks, trending and hidden-gem shelves, global manhwa ratings, and top readers.</p></div>
    <img class="heading-mascot" src="./mascots/curious.png" alt="Curious Aurelis mascot">
  </section>
  <div class="feed-controls">
    <div class="category-pills">
      ${[['all', 'All Discovery'], ['anime', 'Anime'], ['manhwa', 'Manhwa'], ['ratings', 'Global Manhwa Ratings'], ['readers', 'Top Readers']].map(([id, label]) => `<button type="button" class="${tab === id ? 'selected' : ''}" data-discover-tab="${id}">${label}</button>`).join('')}
    </div>
    <select id="discover-genre-filter" aria-label="Filter discovery by genre">
      <option value="all">All genres</option>
      ${availableGenres.map(g => `<option value="${esc(g)}" ${genreFilter === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
    </select>
  </div>
  ${animeSections}
  ${manhwaSections}
  ${ratingShelf}
  ${readersSection}`;
}

function conversationList(state) {
  const conversations = state.platform?.conversations || [];
  return conversations.map(item => {
    const other = item.otherProfile || {};
    const unread = isConversationUnread(item, state.user.id);
    return `<button class="conversation-row ${state.platform.activeConversationId === item.id ? 'selected' : ''}" data-conversation="${esc(item.id)}">${cardImage(other)}<span><strong>${esc(other.displayName || other.username || 'Reader')}</strong><small>${esc(item.lastMessage || 'Conversation started')}</small></span>${unread ? '<i class="unread-dot" aria-label="Unread messages"></i>' : ''}</button>`;
  }).join('') || '<p class="empty-note">No conversations yet. Search for a public reader above to start one.</p>';
}

function messageStream(state) {
  return (state.platform?.messages || []).map(message => `<article class="message-bubble ${message.senderId === state.user.id ? 'mine' : ''}">
    <p>${esc(message.text)}</p>
    <small>${timeLabel(message.createdAt)}${message.senderId === state.user.id ? ' · You' : ''}</small>
    ${message.senderId !== state.user.id ? `<button class="text-button" data-report-message="${esc(message.id)}">Report</button>` : ''}
  </article>`).join('') || '<p class="empty-note">Say hello and start the conversation.</p>';
}

function messagesView(state) {
  const conversation = state.platform?.selectedConversation;
  const other = conversation?.otherProfile || {};
  const matches = state.platform?.messageReaders || [];
  return `<section class="platform-heading"><div><p class="eyebrow">PRIVATE READING ROOM</p><h1>Messages</h1><p>One-to-one conversations with readers you choose. Only the two participants can see a thread.</p></div></section>
  <div class="messages-layout">
    <aside class="message-sidebar">
      <form id="message-search-form" class="message-search">
        <label>Start a conversation<input name="query" required minlength="2" placeholder="Find a reader by username"></label>
        <button class="btn btn-primary">Find reader</button>
      </form>
      ${matches.length ? `<div class="message-reader-results">${matches.map(person => `<article class="message-reader-result">${cardImage(person)}<span><strong>${esc(person.displayName || person.username)}</strong><small>@${esc(person.username || 'reader')}</small></span><button class="btn btn-subtle" data-message-user="${esc(person.uid || person.id)}">Message</button></article>`).join('')}</div>` : ''}
      <h2>Your conversations</h2>
      <div class="conversation-list">${conversationList(state)}</div>
    </aside>
    <section class="message-panel">
      ${conversation ? `<header class="message-thread-head">
        ${cardImage(other)}
        <div>
          <button class="person-name" data-open-profile="${esc(other.uid || '')}">${esc(other.displayName || other.username || 'Reader')}</button>
          <small>@${esc(other.username || 'reader')}</small>
        </div>
        <button class="text-button danger" data-block="${esc(other.uid || '')}">Block</button>
      </header>
      <div class="message-stream" id="message-stream">${messageStream(state)}</div>
      <form id="message-compose-form" class="message-compose">
        <label class="sr-only" for="message-text">Your message</label>
        <textarea id="message-text" name="text" required maxlength="4000" rows="2" placeholder="Write a message… (Enter to send, Shift+Enter for newline)"></textarea>
        <button class="btn btn-primary">Send</button>
      </form>` : `<div class="message-empty"><img src="./mascots/curious.png" alt=""><h2>Choose a conversation</h2><p>Search for a public reader on the left to begin a private thread.</p></div>`}
      ${state.platform?.messagesError ? `<p class="message-error" role="status">${esc(state.platform.messagesError)}</p>` : ''}
    </section>
  </div>`;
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
  const uid = profile.uid || profile.id;
  const own = uid === state.user.id;
  const library = state.platform.profileLibrary || [];
  const animeCompleted = library.filter(item => item.media === 'anime' && item.status === 'completed').length;
  const manhwaCompleted = library.filter(item => item.media === 'manhwa' && item.status === 'completed').length;
  const chaptersRead = library.filter(item => item.media === 'manhwa').reduce((sum, item) => sum + (Number(item.progress) || 0), 0);
  const reviews = library.filter(item => item.review).length;
  const banner = safeImageUrl(profile.banner);

  const favCard = (label, title, media) => {
    if (!title) return '';
    const match = library.find(item => item.media === media && item.title === title);
    return `<article class="fav-showcase-card">
      ${safeImageUrl(match?.cover) ? `<img src="${esc(safeImageUrl(match.cover))}" alt="">` : '<div class="public-title-placeholder">★</div>'}
      <div><p class="eyebrow">${label}</p><strong>${esc(title)}</strong>${match?.rating != null ? `<small>★ ${Number(match.rating).toFixed(1)} / 10</small>` : ''}</div>
    </article>`;
  };

  return `<section class="profile-hero" style="${banner ? `--profile-banner:url('${esc(banner)}')` : ''}">
    <div class="profile-main">
      ${cardImage(profile)}
      <div>
        <p class="eyebrow">AURELIS READER</p>
        <h1>${esc(profile.displayName || profile.username)}</h1>
        <p>@${esc(profile.username)}</p>
        <span>${esc(profile.bio || 'Keeping track of the stories worth remembering.')}</span>
      </div>
    </div>
    <div class="profile-actions">
      ${own
        ? '<button class="btn btn-primary" id="profile-edit">Edit profile</button>'
        : `<button class="btn btn-primary" data-follow="${esc(uid)}">${state.platform.followingIds?.has(uid) ? 'Following' : 'Follow'}</button>
           <button class="btn btn-subtle" data-message-user="${esc(uid)}">Message</button>
           <button class="btn btn-glass" data-block="${esc(uid)}">Block</button>`}
    </div>
  </section>
  <section class="profile-stat-grid">
    <div><strong>${Number(profile.followerCount || 0)}</strong><span>Followers</span></div>
    <div><strong>${Number(profile.followingCount || 0)}</strong><span>Following</span></div>
    <div><strong>${animeCompleted}</strong><span>Anime completed</span></div>
    <div><strong>${manhwaCompleted}</strong><span>Manhwa completed</span></div>
    <div><strong>${chaptersRead}</strong><span>Chapters read</span></div>
    <div><strong>${reviews}</strong><span>Public reviews</span></div>
  </section>
  ${(profile.favoriteAnime || profile.favoriteManhwa) ? `<section class="fav-showcase-grid">
    ${favCard('FAVORITE ANIME', profile.favoriteAnime, 'anime')}
    ${favCard('FAVORITE MANHWA', profile.favoriteManhwa, 'manhwa')}
  </section>` : ''}
  <div class="section-row"><div><h2>${own || profile.libraryPublic ? 'Public archive' : 'Archive privacy'}</h2></div></div>
  ${own || profile.libraryPublic
    ? `<div class="card-grid">${library.map(item => `<article class="public-title-card">${safeImageUrl(item.cover) ? `<img src="${esc(safeImageUrl(item.cover))}" alt="Cover for ${esc(item.title)}" loading="lazy">` : '<div class="public-title-placeholder">A</div>'}<div><span>${item.media === 'anime' ? 'ANIME' : 'MANHWA'} · ${esc(item.status)}</span><h3>${esc(item.title)}</h3>${item.rating != null ? `<strong>★ ${Number(item.rating).toFixed(1)} / 10</strong>` : ''}${item.review ? `<p>${item.review_spoiler ? '<span class="spoiler-label">Review contains spoilers</span>' : esc(item.review)}</p>` : ''}</div></article>`).join('') || '<p class="empty-note">No titles in archive yet.</p>'}</div>`
    : '<p class="empty-note">This reader keeps their library private.</p>'}`;
}

function notificationsView(state) {
  const items = state.platform?.notifications || [];
  const unread = items.filter(item => !item.read).length;
  return `<section class="platform-heading discover-heading">
    <div><p class="eyebrow">YOUR COMMUNITY</p><h1>Notifications</h1><p>${unread ? `${unread} unread update${unread === 1 ? '' : 's'}` : 'You are all caught up.'}</p></div>
    <div class="notification-head-right">
      ${unread ? '<button class="btn btn-subtle" id="mark-all-notifications-read">Mark all read</button>' : ''}
      <img class="heading-mascot" src="./mascots/serious.png" alt="Aurelis mascot holding a notice scroll">
    </div>
  </section>
  <div class="notification-list">${items.map(item => `<article class="notification-card ${item.read ? '' : 'unread'}">${cardImage({ username: item.actorName, displayName: item.actorName, avatar: item.actorAvatar })}<div><strong>${esc(item.actorName || 'A reader')}</strong><p>${item.type === 'follow' ? 'started following you.' : item.type === 'comment' ? `replied to your discussion “${esc(item.postTitle || 'your post')}”.` : item.type === 'reaction' ? `reacted to your discussion “${esc(item.postTitle || 'your post')}”.` : item.type === 'announcement' ? `shared an announcement: ${esc(item.text || '')}` : 'sent you an update.'}</p><small>${dateLabel(item.createdAt)}</small></div>${!item.read ? `<button class="text-button" data-read-notification="${esc(item.id)}">Mark read</button>` : '<span class="read-mark">Read</span>'}</article>`).join('') || `<div class="library-empty"><img class="mascot-inline" src="./mascots/serious.png" alt=""><h3>No notifications yet</h3><p>New follows, replies, reactions, and platform announcements will show up here.</p></div>`}</div>`;
}

function adminView(state) {
  if (!state.user.admin) {
    const eligible = String(state.user.email || '').toLowerCase() === 'aravraina09@gmail.com';
    const unexpected = state.platform?.unexpectedAdmins || [];
    return `<section class="platform-heading"><div><p class="eyebrow">RESTRICTED ACCESS</p><h1>Admin Control Center</h1><p>${eligible ? 'Initialize the verified designated administrator account.' : 'Administrator access is limited to the verified designated account.'}</p></div></section>
    <div class="admin-gate">
      <img class="mascot-inline" src="./mascots/serious.png" alt="">
      <h2>${eligible ? 'Administrator setup' : 'You do not have access'}</h2>
      <p>${eligible ? 'The secure backend checks your verified Google account and assigns the Firebase custom claim. Browser-side checks never grant admin power.' : 'Sign in using the designated administrator email to initialize or use the admin tools.'}</p>
      ${eligible ? '<button class="btn btn-primary" id="initialize-admin">Initialize administrator role</button>' : ''}
      ${unexpected.length ? `<div class="admin-warning"><p><strong>Dry-run audit notice:</strong> ${unexpected.length} other account(s) currently hold admin claims (${unexpected.map(u => esc(u.email || u.uid)).join(', ')}). Review them in the Admin Center before taking action.</p></div>` : ''}
    </div>`;
  }

  const p = state.platform || {};
  const overview = p.adminOverview || {};
  const tab = p.adminTab || 'overview';
  const unexpected = p.unexpectedAdmins || [];

  let panelHtml = '';
  if (tab === 'users') {
    const users = p.adminUsers || [];
    panelHtml = `<section class="admin-panel-section">
      <form id="admin-user-search" class="discover-search">
        <input name="query" value="${esc(p.adminUserQuery || '')}" placeholder="Search users by username, display name, email, or UID">
        <button class="btn btn-primary">Load / Search users</button>
      </form>
      <div class="admin-table-wrap">
        ${users.length ? `<table class="admin-table"><thead><tr><th>User</th><th>Email</th><th>Status</th><th>Role</th><th>Actions</th></tr></thead><tbody>
          ${users.map(u => `<tr>
            <td><strong>${esc(u.displayName || u.username || 'Reader')}</strong><br><small>@${esc(u.username || '—')} · ${esc(u.uid)}</small></td>
            <td>${esc(u.email || '—')}</td>
            <td><span class="status-pill status-${esc(u.status || 'active')}">${esc(u.status || 'active')}</span></td>
            <td>${u.admin ? '<span class="admin-badge">ADMIN</span>' : 'Reader'}</td>
            <td class="admin-row-actions">
              <button class="btn btn-subtle" data-admin-op="inspectUser" data-target="${esc(u.uid)}">Inspect</button>
              ${u.status !== 'suspended' ? `<button class="btn btn-subtle" data-admin-op="suspendUser" data-target="${esc(u.uid)}">Suspend</button>` : ''}
              ${u.status !== 'banned' ? `<button class="btn btn-subtle danger" data-admin-op="banUser" data-target="${esc(u.uid)}">Ban</button>` : `<button class="btn btn-subtle" data-admin-op="unbanUser" data-target="${esc(u.uid)}">Unban</button>`}
              <button class="btn btn-subtle danger" data-admin-op="deleteUser" data-target="${esc(u.uid)}">Delete</button>
            </td>
          </tr>`).join('')}
        </tbody></table>` : '<p class="empty-note">Click “Load / Search users” to view registered accounts.</p>'}
      </div>
      ${p.adminInspectedUser ? `<div class="admin-inspect-box"><h3>User details: ${esc(p.adminInspectedUser.username || p.adminInspectedUser.uid)}</h3><pre>${esc(JSON.stringify(p.adminInspectedUser, null, 2))}</pre></div>` : ''}
    </section>`;
  } else if (tab === 'posts') {
    const posts = p.adminPosts || [];
    panelHtml = `<section class="admin-panel-section">
      <div class="section-row"><div><h2>Discussions &amp; comments</h2><p>Lock, pin, inspect replies, or remove community posts.</p></div><button class="btn btn-subtle" data-admin-op="loadPosts">Refresh posts</button></div>
      <div class="admin-list">
        ${posts.map(post => `<article class="admin-item-card">
          <div>
            <strong>${esc(post.title)}</strong>
            <small>@${esc(post.authorName)} · ${categoryName(post.category)} · ${Number(post.commentCount || 0)} comments ${post.pinned ? '· Pinned' : ''} ${post.locked ? '· Locked' : ''}</small>
          </div>
          <div class="admin-row-actions">
            <button class="btn btn-subtle" data-admin-op="inspectPost" data-target="${esc(post.id)}">Comments</button>
            <button class="btn btn-subtle" data-admin-op="${post.locked ? 'unlockPost' : 'lockPost'}" data-target="${esc(post.id)}">${post.locked ? 'Unlock' : 'Lock'}</button>
            <button class="btn btn-subtle" data-admin-op="${post.pinned ? 'unpinPost' : 'pinPost'}" data-target="${esc(post.id)}">${post.pinned ? 'Unpin' : 'Pin'}</button>
            <button class="btn btn-subtle danger" data-admin-op="deletePost" data-target="${esc(post.id)}">Delete</button>
          </div>
        </article>`).join('') || '<p class="empty-note">Click “Refresh posts” to load recent discussions.</p>'}
      </div>
      ${p.adminInspectedPost ? `<div class="admin-inspect-box">
        <h3>Comments on: ${esc(p.adminInspectedPost.post?.title || '')}</h3>
        ${(p.adminInspectedPost.comments || []).map(c => `<div class="admin-comment-row"><span><strong>@${esc(c.authorName)}</strong>: ${esc(c.text)}</span><button class="text-button danger" data-admin-op="deleteComment" data-target="${esc(p.adminInspectedPost.post.id)}/${esc(c.id)}">Delete</button></div>`).join('') || '<p class="empty-note">No comments on this post.</p>'}
      </div>` : ''}
    </section>`;
  } else if (tab === 'reports') {
    const reports = p.adminReports || [];
    panelHtml = `<section class="admin-panel-section">
      <div class="section-row"><div><h2>Pending moderation reports</h2><p>Inspect reported posts, comments, messages, users, or metadata issues.</p></div><button class="btn btn-subtle" data-admin-op="loadReports">Refresh reports</button></div>
      <div class="admin-list">
        ${reports.map(rep => `<article class="admin-item-card">
          <div>
            <strong>${esc(rep.contentType)} · ${esc(rep.reason)}</strong>
            <small>ID: ${esc(rep.contentId)} · ${dateLabel(rep.createdAt)}${rep.detail ? ` · ${esc(rep.detail)}` : ''}</small>
          </div>
          <div class="admin-row-actions">
            <button class="btn btn-subtle" data-admin-op="inspectReport" data-target="${esc(rep.id)}">Inspect</button>
            <button class="btn btn-subtle" data-admin-op="dismissReport" data-target="${esc(rep.id)}">Dismiss</button>
            <button class="btn btn-subtle danger" data-admin-op="resolveReportRemove" data-target="${esc(rep.id)}">Resolve &amp; Remove</button>
          </div>
        </article>`).join('') || '<p class="empty-note">No pending reports (or click “Refresh reports”).</p>'}
      </div>
      ${p.adminInspectedReport ? `<div class="admin-inspect-box"><h3>Report details</h3><pre>${esc(JSON.stringify(p.adminInspectedReport, null, 2))}</pre></div>` : ''}
    </section>`;
  } else if (tab === 'announcements') {
    panelHtml = `<section class="admin-panel-section">
      <form id="admin-announcement-form" class="community-form">
        <label>Publish platform announcement<textarea name="message" required maxlength="1500" placeholder="Share a maintenance note, milestone, or community update…"></textarea></label>
        <button class="btn btn-primary">Publish announcement</button>
      </form>
    </section>`;
  } else {
    panelHtml = `<section class="admin-panel-section">
      <div class="admin-audit-card">
        <div>
          <h3>Administrator security &amp; permissions audit</h3>
          <p>Run a non-destructive dry-run scan to verify which accounts currently hold the Firebase <code>admin</code> custom claim. To grant admin access to another trusted person later, use <code>grantadmin &lt;username-or-email&gt;</code> in the console below (they must sign out and back in to refresh their ID token).</p>
        </div>
        <button class="btn btn-subtle" data-admin-op="auditAdmins">Run admin permissions dry-run</button>
      </div>
      ${p.adminAuditResult ? `<div class="admin-inspect-box"><pre>${esc(JSON.stringify(p.adminAuditResult, null, 2))}</pre></div>` : ''}
      ${unexpected.length ? `<p class="form-error">Non-designated admin claims found: ${unexpected.map(a => esc(a.email || a.uid)).join(', ')}</p>` : ''}
    </section>`;
  }

  return `<section class="platform-heading"><div><p class="eyebrow">PRIVILEGED OPERATIONS</p><h1>Admin Control Center</h1><p>Moderation, account administration, and audited command gateway.</p></div><span class="admin-badge">ADMIN</span></section>
  <div class="admin-stat-grid">${[['Users', overview.users], ['Active accounts', overview.activeUsers], ['Anime', overview.anime], ['Manhwa', overview.manhwa], ['Discussions', overview.posts], ['Comments', overview.comments], ['Pending reports', overview.pendingReports]].map(([label, value]) => `<div><strong>${Number(value || 0)}</strong><span>${label}</span></div>`).join('')}</div>
  <div class="feed-controls">
    <div class="category-pills">
      ${[['overview', 'Overview & Audit'], ['users', 'Users'], ['posts', 'Discussions'], ['reports', 'Reports'], ['announcements', 'Announcements']].map(([id, label]) => `<button type="button" class="${tab === id ? 'selected' : ''}" data-admin-tab="${id}">${label}</button>`).join('')}
    </div>
  </div>
  ${panelHtml}
  <section class="admin-console">
    <header><div><span class="console-indicator"></span><strong>Aurelis Admin Console</strong></div><span>Restricted · audited</span></header>
    <div id="console-output" class="console-output"><p>Secure command gateway ready. Type <code>help</code> for supported operations.</p></div>
    <form id="admin-command-form"><label for="admin-command-input">aurelis-admin$</label><input id="admin-command-input" name="command" autocomplete="off" spellcheck="false" placeholder="help"><button class="btn btn-primary">Run command</button></form>
  </section>`;
}

export function platformView(state) {
  if (state.platformError) {
    return `<div class="library-empty"><img class="mascot-inline" src="./mascots/serious.png" alt=""><h2>This page could not load</h2><p>${esc(state.platformError)}</p><button class="btn btn-primary" data-retry-platform>Try again</button></div>`;
  }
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
      state.view = 'messages';
      state.detail = null;
      state.collection = null;
      state.platform.activeConversationId = result.conversation.id;
      state.platform.messageReaders = [];
      await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  const reportMessage = event.target.closest('[data-report-message]');
  if (reportMessage) {
    const reason = prompt('Report reason (inappropriate, spam, harassment, impersonation, or other):', 'inappropriate');
    if (!reason) return true;
    try {
      await api('/api/community/report', { method: 'POST', body: JSON.stringify({ contentType: 'message', contentId: reportMessage.dataset.reportMessage, postId: state.platform.activeConversationId, reason: reason.trim().toLowerCase() }) });
      toast('Message report sent to moderators');
    } catch (error) { toast(error.message); }
    return true;
  }
  const follow = event.target.closest('[data-follow]');
  if (follow) {
    try {
      const result = await api('/api/social/follow', { method: 'POST', body: JSON.stringify({ targetId: follow.dataset.follow }) });
      toast(result.following ? 'Following reader' : 'Unfollowed reader');
      await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  const block = event.target.closest('[data-block]');
  if (block) {
    if (!confirm('Block this reader? Their activity, messages, and interactions with you will be restricted.')) return true;
    try {
      await api('/api/social/block', { method: 'POST', body: JSON.stringify({ targetId: block.dataset.block }) });
      toast('Block setting updated');
      await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  const postButton = event.target.closest('[data-post]');
  if (postButton) {
    try { state.selectedPost = await api(`/api/community/posts/${encodeURIComponent(postButton.dataset.post)}`); await refresh(false); }
    catch (error) { toast(error.message); }
    return true;
  }
  if (event.target.closest('[data-clear-post]')) { state.selectedPost = null; await refresh(false); return true; }
  const delOwnPost = event.target.closest('[data-delete-own-post]');
  if (delOwnPost) {
    if (!confirm('Delete your discussion post?')) return true;
    try {
      await api(`/api/community/posts/${encodeURIComponent(delOwnPost.dataset.deleteOwnPost)}`, { method: 'DELETE' });
      state.selectedPost = null;
      toast('Discussion deleted');
      await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  const delOwnComment = event.target.closest('[data-delete-own-comment]');
  if (delOwnComment) {
    const [postId, commentId] = delOwnComment.dataset.deleteOwnComment.split('/');
    if (!confirm('Delete your reply?')) return true;
    try {
      await api(`/api/community/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' });
      state.selectedPost = await api(`/api/community/posts/${encodeURIComponent(postId)}`);
      toast('Reply deleted');
      await refresh(false);
    } catch (error) { toast(error.message); }
    return true;
  }
  const reply = event.target.closest('[data-reply-comment]');
  if (reply) {
    const parentInput = document.querySelector('#comment-form [name="parentId"]');
    const textInput = document.querySelector('#comment-form [name="text"]');
    if (parentInput) parentInput.value = reply.dataset.replyComment;
    textInput?.focus();
    return true;
  }
  const reaction = event.target.closest('[data-react]');
  if (reaction) {
    try { await api('/api/community/react', { method: 'POST', body: JSON.stringify({ postId: reaction.dataset.react, reaction: reaction.dataset.reaction }) }); await refresh(); }
    catch (error) { toast(error.message); }
    return true;
  }
  const report = event.target.closest('[data-report]');
  if (report) {
    const reason = prompt('Report reason (inappropriate, spam, harassment, impersonation, or other):', 'inappropriate');
    if (!reason) return true;
    try {
      await api('/api/community/report', { method: 'POST', body: JSON.stringify({ contentType: report.dataset.report, contentId: report.dataset.id, postId: state.selectedPost?.post?.id || '', reason: reason.trim().toLowerCase() }) });
      toast('Report sent to moderators');
    } catch (error) { toast(error.message); }
    return true;
  }
  const category = event.target.closest('[data-community-category]');
  if (category) {
    state.communityCategory = category.dataset.communityCategory;
    state.selectedPost = null;
    await refresh();
    return true;
  }
  const discoverTab = event.target.closest('[data-discover-tab]');
  if (discoverTab) {
    state.discoverTab = discoverTab.dataset.discoverTab;
    await refresh(false);
    return true;
  }
  const adminTab = event.target.closest('[data-admin-tab]');
  if (adminTab) {
    state.platform.adminTab = adminTab.dataset.adminTab;
    try {
      if (state.platform.adminTab === 'users' && !state.platform.adminUsers) {
        state.platform.adminUsers = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'users', payload: { query: '' } }) })).users;
      } else if (state.platform.adminTab === 'posts' && !state.platform.adminPosts) {
        state.platform.adminPosts = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'posts' }) })).posts;
      } else if (state.platform.adminTab === 'reports' && !state.platform.adminReports) {
        state.platform.adminReports = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'reports' }) })).reports;
      }
    } catch (error) { toast(error.message); }
    await refresh(false);
    return true;
  }
  const adminOp = event.target.closest('[data-admin-op]');
  if (adminOp) {
    const op = adminOp.dataset.adminOp;
    const target = adminOp.dataset.target || '';
    try {
      if (op === 'auditAdmins') {
        state.platform.adminAuditResult = await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'auditAdmins' }) });
      } else if (op === 'inspectUser') {
        state.platform.adminInspectedUser = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'user', target }) })).user;
      } else if (op === 'suspendUser' || op === 'banUser' || op === 'unbanUser') {
        const status = op === 'suspendUser' ? 'suspended' : op === 'banUser' ? 'banned' : 'active';
        if (!confirm(`Set account ${target} to ${status}?`)) return true;
        await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'setAccountStatus', target, payload: { status } }) });
        state.platform.adminUsers = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'users', payload: { query: state.platform.adminUserQuery || '' } }) })).users;
        toast(`Account updated to ${status}`);
      } else if (op === 'deleteUser') {
        if (!confirm(`PERMANENTLY delete user ${target} and all their library & posts?`)) return true;
        await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'deleteUser', target }) });
        state.platform.adminUsers = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'users', payload: { query: state.platform.adminUserQuery || '' } }) })).users;
        toast('Account deleted');
      } else if (op === 'loadPosts') {
        state.platform.adminPosts = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'posts' }) })).posts;
      } else if (op === 'inspectPost') {
        state.platform.adminInspectedPost = await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'post', target }) });
      } else if (op === 'lockPost' || op === 'unlockPost' || op === 'pinPost' || op === 'unpinPost') {
        const mode = op.replace('Post', '');
        await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'moderatePost', target, payload: { mode } }) });
        state.platform.adminPosts = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'posts' }) })).posts;
        toast(`Discussion ${mode}ed`);
      } else if (op === 'deletePost') {
        if (!confirm('Delete this discussion and all its comments?')) return true;
        await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'deletePost', target }) });
        state.platform.adminPosts = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'posts' }) })).posts;
        state.platform.adminInspectedPost = null;
        toast('Discussion deleted');
      } else if (op === 'deleteComment') {
        if (!confirm('Delete this comment and its replies?')) return true;
        await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'deleteComment', target }) });
        const postId = target.split('/')[0];
        state.platform.adminInspectedPost = await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'post', target: postId }) });
        toast('Comment deleted');
      } else if (op === 'loadReports') {
        state.platform.adminReports = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'reports' }) })).reports;
      } else if (op === 'inspectReport') {
        state.platform.adminInspectedReport = await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'report', target }) });
      } else if (op === 'dismissReport') {
        await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'dismissReport', target }) });
        state.platform.adminReports = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'reports' }) })).reports;
        toast('Report dismissed');
      } else if (op === 'resolveReportRemove') {
        if (!confirm('Resolve this report and delete the reported content?')) return true;
        await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'resolveReport', target, payload: { remove: true, resolution: 'Removed during review' } }) });
        state.platform.adminReports = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'reports' }) })).reports;
        toast('Report resolved & content removed');
      }
      await refresh(false);
    } catch (error) { toast(error.message); }
    return true;
  }
  const profile = event.target.closest('[data-open-profile]');
  if (profile && profile.dataset.openProfile) {
    state.profileId = profile.dataset.openProfile;
    state.view = 'profile';
    await refresh();
    return true;
  }
  if (event.target.closest('#profile-edit')) { document.querySelector('#settings-open')?.click(); return true; }
  const read = event.target.closest('[data-read-notification]');
  if (read) {
    try {
      await api(`/api/social/notifications/${encodeURIComponent(read.dataset.readNotification)}`, { method: 'PATCH', body: JSON.stringify({ read: true }) });
      await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  if (event.target.closest('#mark-all-notifications-read')) {
    try {
      const unread = (state.platform?.notifications || []).filter(n => !n.read);
      await Promise.all(unread.map(n => api(`/api/social/notifications/${encodeURIComponent(n.id)}`, { method: 'PATCH', body: JSON.stringify({ read: true }) })));
      toast('All notifications marked read');
      await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  if (event.target.closest('#initialize-admin')) {
    try {
      const res = await api('/api/admin/initialize', { method: 'POST', body: '{}' });
      state.platform.unexpectedAdmins = res.unexpectedAdmins || [];
      await refresh();
      toast('Administrator access is ready.');
    } catch (error) { toast(error.message); }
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
      await refresh(false);
    } catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'post-form') {
    event.preventDefault();
    const values = new FormData(form);
    try {
      await api('/api/community/posts', {
        method: 'POST',
        body: JSON.stringify({
          title: values.get('title'),
          category: values.get('category'),
          seriesTitle: values.get('seriesTitle'),
          body: values.get('body'),
          spoiler: values.has('spoiler')
        })
      });
      toast('Discussion published');
      await refresh();
    } catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'comment-form') {
    event.preventDefault();
    const values = new FormData(form);
    try {
      await api('/api/community/comment', {
        method: 'POST',
        body: JSON.stringify({
          postId: state.selectedPost.post.id,
          parentId: values.get('parentId'),
          text: values.get('text'),
          spoiler: values.has('spoiler')
        })
      });
      toast('Reply posted');
      state.selectedPost = await api(`/api/community/posts/${encodeURIComponent(state.selectedPost.post.id)}`);
      await refresh(false);
    } catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'discover-form') {
    event.preventDefault();
    state.discoverQuery = new FormData(form).get('query') || '';
    await refresh();
    return true;
  }
  if (form.id === 'admin-user-search') {
    event.preventDefault();
    const q = String(new FormData(form).get('query') || '').trim();
    state.platform.adminUserQuery = q;
    try {
      state.platform.adminUsers = (await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'users', payload: { query: q } }) })).users;
      await refresh(false);
    } catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'admin-announcement-form') {
    event.preventDefault();
    const message = String(new FormData(form).get('message') || '').trim();
    if (!message) return true;
    try {
      await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: 'announcement', payload: { message } }) });
      form.reset();
      toast('Announcement published');
    } catch (error) { toast(error.message); }
    return true;
  }
  if (form.id === 'admin-command-form') {
    event.preventDefault();
    const input = form.elements.command;
    const line = input.value.trim();
    if (!line) return true;
    const [command, ...args] = line.split(/\s+/);
    const target = args.join(' ');
    const output = document.querySelector('#console-output');
    if (command === 'clear') { output.innerHTML = ''; input.value = ''; return true; }
    if (command === 'help') {
      output.insertAdjacentHTML('beforeend', '<p>help · stats · auditadmins · users [query] · user &lt;name&gt; · suspend &lt;name&gt; · ban &lt;name&gt; · unban &lt;name&gt; · grantadmin &lt;name&gt; · revokeadmin &lt;name&gt; · deleteuser &lt;name&gt; · posts · post &lt;id&gt; · deletepost &lt;id&gt; · deletecomment &lt;postId/commentId&gt; · lockpost &lt;id&gt; · unlockpost &lt;id&gt; · pinpost &lt;id&gt; · unpinpost &lt;id&gt; · reports · report &lt;id&gt; · dismissreport &lt;id&gt; · resolve &lt;id&gt; [remove] · announcement &lt;text&gt; · clear</p>');
      input.value = '';
      return true;
    }
    const commands = {
      stats: ['overview', ''],
      auditadmins: ['auditAdmins', ''],
      users: ['users', '', { query: target }],
      user: ['user', target],
      suspend: ['setAccountStatus', target, { status: 'suspended' }],
      ban: ['setAccountStatus', target, { status: 'banned' }],
      unban: ['setAccountStatus', target, { status: 'active' }],
      grantadmin: ['setAdmin', target, { grant: true }],
      revokeadmin: ['setAdmin', target, { grant: false }],
      deleteuser: ['deleteUser', target],
      posts: ['posts', ''],
      post: ['post', args[0] || ''],
      deletepost: ['deletePost', target],
      deletecomment: ['deleteComment', target],
      lockpost: ['moderatePost', target, { mode: 'lock' }],
      unlockpost: ['moderatePost', target, { mode: 'unlock' }],
      pinpost: ['moderatePost', target, { mode: 'pin' }],
      unpinpost: ['moderatePost', target, { mode: 'unpin' }],
      reports: ['reports', ''],
      report: ['report', args[0] || ''],
      dismissreport: ['dismissReport', target],
      resolve: ['resolveReport', args[0] || '', { remove: args.includes('remove'), resolution: args.includes('remove') ? 'Removed during review' : 'Reviewed and retained' }],
      announcement: ['announcement', '', { message: target }]
    };
    const item = commands[command];
    if (!item) { output.insertAdjacentHTML('beforeend', `<p class="console-error">Unknown command “${esc(command)}”. Type help.</p>`); input.value = ''; return true; }
    if (!target && ['user', 'suspend', 'ban', 'unban', 'grantadmin', 'revokeadmin', 'deleteuser', 'post', 'deletepost', 'deletecomment', 'lockpost', 'unlockpost', 'pinpost', 'unpinpost', 'report', 'dismissreport', 'resolve'].includes(command)) {
      output.insertAdjacentHTML('beforeend', `<p class="console-error">${esc(command)} needs an argument.</p>`);
      input.value = '';
      return true;
    }
    const destructive = ['suspend', 'ban', 'unban', 'grantadmin', 'revokeadmin', 'deleteuser', 'deletepost', 'deletecomment', 'lockpost', 'unlockpost', 'pinpost', 'unpinpost', 'dismissreport', 'resolve'].includes(command);
    if (destructive && !confirm(`Confirm admin command: ${line}?`)) { input.value = ''; return true; }
    output.insertAdjacentHTML('beforeend', `<p><span>›</span> ${esc(line)}</p>`);
    try {
      const result = await api('/api/admin', { method: 'POST', body: JSON.stringify({ action: item[0], target: item[1], payload: item[2] || {} }) });
      renderPostResults(output, result);
    } catch (error) {
      output.insertAdjacentHTML('beforeend', `<p class="console-error">${esc(error.message)}</p>`);
    }
    input.value = '';
    output.scrollTop = output.scrollHeight;
    return true;
  }
  return false;
}

export function handlePlatformChange(event, state, refresh) {
  if (event.target.id === 'community-sort') { state.communitySort = event.target.value; refresh(); return true; }
  if (event.target.id === 'discover-genre-filter') { state.discoverGenre = event.target.value; refresh(false); return true; }
  if (event.target.id === 'discover-reader-sort') { state.readerSort = event.target.value; refresh(false); return true; }
  if (event.target.id === 'global-rating-genre') { state.platform.ratingGenre = event.target.value; refresh(false); return true; }
  if (event.target.id === 'global-rating-sort') { state.platform.ratingSort = event.target.value; refresh(false); return true; }
  return false;
}
