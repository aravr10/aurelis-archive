import {
  api,
  firebaseReady,
  firebaseSetupError,
  resetPassword,
  signInWithGoogle,
  uploadUserImage,
  usingLocalBackend,
  waitForAuth
} from './backend.js';
import {
  handlePlatformChange,
  handlePlatformClick,
  handlePlatformSubmit,
  loadPlatformView,
  platformView,
  updateMessagesUnreadBadge
} from './platform.js?v=20261210';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const state = {
  user: null,
  entries: [],
  collections: [],
  platform: {},
  notifications: [],
  view: 'dashboard',
  query: '',
  sort: 'updated',
  filterStatus: 'all',
  filterMedia: 'all',
  filterTag: '',
  detail: null,
  editId: null,
  authMode: 'signin',
  surpriseMedia: 'all',
  surpriseGenre: 'all',
  surpriseMinimum: 0,
  surprisePrioritizePlanning: true,
  surpriseIncludeDiscover: false,
  surpriseSeen: [],
  surprisePick: null,
  surpriseExternalPick: null,
  collectionDropdownOpen: false,
  collectionSearch: '',
  pendingAvatarFile: null,
  pendingAvatarPreviewUrl: '',
  pendingCoverFile: null
};

const statusNames = {
  planning: 'Plan to Watch / Read',
  current: 'In progress',
  completed: 'Completed',
  hold: 'On hold',
  dropped: 'Dropped'
};
const planLabel = media => media === 'anime' ? 'Plan to Watch' : media === 'manhwa' ? 'Plan to Read' : 'Plan to Watch / Read';
const statusLabel = (status, media) => status === 'planning' ? planLabel(media) : statusNames[status] || 'In progress';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function releaseStatusLabel(code) {
  const map = {
    RELEASING: 'Ongoing',
    FINISHED: 'Finished',
    HIATUS: 'On hiatus',
    CANCELLED: 'Cancelled',
    NOT_YET_RELEASED: 'Upcoming'
  };
  return map[String(code || '').toUpperCase()] || '';
}

function validateEntryUpdate(current, patch) {
  const next = { ...current, ...patch };
  if (next.progress != null && (!Number.isFinite(Number(next.progress)) || Number(next.progress) < 0)) {
    throw new Error('Progress must be zero or higher.');
  }
  if (next.total != null && (!Number.isFinite(Number(next.total)) || Number(next.total) < 0)) {
    throw new Error('Total episodes or chapters must be zero or higher.');
  }
  if (next.total != null && Number(next.progress || 0) > Number(next.total)) {
    const unit = next.media === 'manhwa' ? 'Read chapters' : 'Watched episodes';
    throw new Error(`${unit} (${next.progress}) cannot exceed the known total (${next.total}).`);
  }
  if (next.rating != null && (Number(next.rating) < 0 || Number(next.rating) > 10)) {
    throw new Error('Rating must be between 0 and 10.');
  }
}

const save = (id, data) => {
  const current = state.entries.find(entry => String(entry.id) === String(id));
  validateEntryUpdate(current, data);
  return api(`/api/library/${id}`, { method: 'PATCH', body: JSON.stringify(data) }).then(({ entry }) => {
    const i = state.entries.findIndex(e => String(e.id) === String(id));
    if (i >= 0) state.entries[i] = entry;
    if (String(state.detail?.id) === String(id)) state.detail = entry;
    render();
    return entry;
  });
};

function toast(s) {
  const t = $('#toast');
  t.textContent = s;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2800);
}

function img(e, cls = 'mini-cover') {
  return e.cover
    ? `<img class="${cls}" src="${esc(e.cover)}" alt="" loading="lazy" onerror="this.style.display='none'">`
    : `<div class="${cls} cover-placeholder">${esc(e.title)}</div>`;
}

function stats() {
  const e = state.entries;
  const anime = e.filter(item => item.media === 'anime');
  const manhwa = e.filter(item => item.media === 'manhwa');
  const completionPercent = items => items.length ? Math.round(100 * items.filter(item => item.status === 'completed').length / items.length) : 0;
  const avg = e.filter(item => item.rating != null);
  return {
    anime: anime.length,
    manhwa: manhwa.length,
    completed: e.filter(item => item.status === 'completed').length,
    animeCompleted: anime.filter(item => item.status === 'completed').length,
    manhwaCompleted: manhwa.filter(item => item.status === 'completed').length,
    animeCompletionPercent: completionPercent(anime),
    manhwaCompletionPercent: completionPercent(manhwa),
    current: e.filter(item => item.status === 'current').length,
    planning: e.filter(item => item.status === 'planning').length,
    total: e.length,
    completedPercent: completionPercent(e),
    episodes: anime.reduce((sum, item) => sum + (Number(item.progress) || 0), 0),
    chapters: manhwa.reduce((sum, item) => sum + (Number(item.progress) || 0), 0),
    avg: avg.length ? (avg.reduce((sum, item) => sum + Number(item.rating), 0) / avg.length).toFixed(1) : '—'
  };
}

function sorted(list) {
  return [...list].sort((a, b) => {
    switch (state.sort) {
      case 'alphabet': return a.title.localeCompare(b.title);
      case 'reverse': return b.title.localeCompare(a.title);
      case 'high': return (b.rating ?? -1) - (a.rating ?? -1);
      case 'low': return (a.rating ?? 99) - (b.rating ?? 99);
      case 'added': return String(b.created_at || b.id).localeCompare(String(a.created_at || a.id));
      case 'progress': return (b.progress || 0) - (a.progress || 0);
      case 'completed': return (b.completed || '').localeCompare(a.completed || '');
      default: return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
    }
  });
}

function filtered() {
  const e = state.entries.filter(x => {
    const q = state.query.toLowerCase();
    const hay = [x.title, ...(x.alt_titles || []), x.creator, x.publishers, x.notes, x.review].join(' ').toLowerCase();
    if (q && !hay.includes(q)) return false;
    if (!['current', 'completed', 'planning'].includes(state.view) && state.filterStatus !== 'all' && x.status !== state.filterStatus) return false;
    if (state.view !== 'anime' && state.view !== 'manhwa' && state.filterMedia !== 'all' && x.media !== state.filterMedia) return false;
    if (state.filterTag && !(x.genres || []).concat(x.tags || []).includes(state.filterTag)) return false;
    switch (state.view) {
      case 'anime': return x.media === 'anime';
      case 'manhwa': return x.media === 'manhwa';
      case 'current': return x.status === 'current';
      case 'completed': return x.status === 'completed';
      case 'planning': return x.status === 'planning';
      case 'favorites': return Boolean(x.favorite);
      default: return true;
    }
  });
  return sorted(e);
}

function heading(title, subtitle, action = '') {
  return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div>${action}</div>`;
}

function statistics() {
  const e = state.entries;
  const s = stats();
  const counts = Array.from({ length: 10 }, (_, i) => e.filter(x => x.rating != null && Math.round(x.rating) === i + 1).length);
  const max = Math.max(1, ...counts);
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date();
    d.setMonth(d.getMonth() - 5 + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return { key, label: d.toLocaleDateString(undefined, { month: 'short' }), n: e.filter(x => x.completed?.startsWith(key)).length };
  });
  const mmax = Math.max(1, ...months.map(x => x.n));
  const animePct = s.animeCompletionPercent;
  const manhwaPct = s.manhwaCompletionPercent;
  const hasMilestone = s.completed >= 3 || s.chapters >= 50 || s.episodes >= 24;

  return `${heading('Your story so far', 'Independent anime and manhwa statistics alongside your combined library activity.')}
  ${hasMilestone ? `<section class="milestone-banner"><img src="./mascots/excited.png" alt="Excited Aurelis mascot"><div><p class="eyebrow">ARCHIVE MILESTONE</p><h2>${s.completed} stories completed · ${s.episodes} episodes &amp; ${s.chapters} chapters logged</h2><p>Every series in your archive builds a clearer picture of what you love.</p></div></section>` : ''}
  <div class="stats-grid">
    <div class="stat-card"><span class="stat-icon">◷</span><div><div class="stat-value">${s.current}</div><div class="stat-name">In progress</div></div></div>
    <div class="stat-card"><span class="stat-icon">✓</span><div><div class="stat-value">${s.completed}</div><div class="stat-name">Completed across both formats</div></div></div>
    <div class="stat-card"><span class="stat-icon">⌑</span><div><div class="stat-value">${s.planning}</div><div class="stat-name">Planned to watch or read</div></div></div>
    <div class="stat-card"><span class="stat-icon">★</span><div><div class="stat-value">${s.avg}</div><div class="stat-name">Average rating</div></div></div>
  </div>
  <div class="stats-grid media-stats">
    <section class="detail-box">
      <p class="eyebrow">ANIME</p>
      <h2>${s.animeCompleted} <small>/ ${s.anime} completed</small></h2>
      <p>${s.episodes} episodes watched · ${animePct}% anime completion</p>
      <div class="card-progress"><span style="width:${animePct}%"></span></div>
    </section>
    <section class="detail-box">
      <p class="eyebrow">MANHWA</p>
      <h2>${s.manhwaCompleted} <small>/ ${s.manhwa} completed</small></h2>
      <p>${s.chapters} chapters read · ${manhwaPct}% manhwa completion</p>
      <div class="card-progress"><span style="width:${manhwaPct}%"></span></div>
    </section>
    <section class="detail-box">
      <p class="eyebrow">COMBINED LIBRARY</p>
      <h2>${s.completed} <small>/ ${s.total} completed</small></h2>
      <p>${s.total} total titles saved · episodes and chapters are tracked independently.</p>
      <div class="card-progress"><span style="width:${s.completedPercent}%"></span></div>
    </section>
  </div>
  <div class="detail-grid">
    <section class="detail-box"><h3>Titles completed by month</h3><div class="chart">${months.map(x => `<div class="bar-wrap"><div class="bar" style="height:${x.n / mmax * 85}%"></div>${x.label}<b>${x.n}</b></div>`).join('')}</div></section>
    <section class="detail-box"><h3>Your rating spread</h3><div class="rating-bars">${counts.map((n, i) => `<div class="rating-bar"><i style="height:${n / max * 95}px"></i>${i + 1}</div>`).join('')}</div></section>
    <section class="detail-box"><h3>Watching &amp; reading activity</h3><p>${s.episodes} anime episodes watched<br>${s.chapters} manhwa chapters read<br>${s.anime} anime titles · ${s.manhwa} manhwa titles</p></section>
    <section class="detail-box"><h3>Most common genres</h3><p>${Object.entries(e.flatMap(x => x.genres || []).reduce((a, g) => { a[g] = (a[g] || 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([g, n]) => `${esc(g)} (${n})`).join(' · ') || 'Add some titles to see your genre mix.'}</p></section>
  </div>`;
}

function collectionsView() {
  return `${heading('Collections', 'Gather titles into your own little shelves.', `<button class="btn btn-primary" id="new-collection">＋ New collection</button>`)}
  ${state.collections.length
    ? `<div class="collection-list">${state.collections.map(c => {
      const thumbs = c.entry_ids.map(id => state.entries.find(e => String(e.id) === String(id))?.cover).filter(Boolean).slice(0, 3);
      return `<div class="collection-card">
        ${thumbs.length ? `<div class="collection-thumbs">${thumbs.map(t => `<img src="${esc(t)}" alt="">`).join('')}</div>` : ''}
        <h3>${esc(c.name)}</h3>
        <p>${c.entry_ids.length} ${c.entry_ids.length === 1 ? 'title' : 'titles'}</p>
        <div class="collection-actions"><button class="btn btn-subtle" data-open-collection="${esc(c.id)}">View titles</button><button class="text-button danger" data-delete-collection="${esc(c.id)}">Delete</button></div>
      </div>`;
    }).join('')}</div>`
    : `<div class="library-empty"><img class="mascot-inline" src="./mascots/sleepy.png" alt=""><h3>Your shelves, your way.</h3><p>Create a collection for favorites, comfort reads, or your next top ten.</p><button class="btn btn-primary" id="new-collection">＋ New collection</button></div>`}`;
}

function collectionDetail(c) {
  const entries = c.entry_ids.map(id => state.entries.find(e => String(e.id) === String(id))).filter(Boolean);
  const available = state.entries.filter(e => !c.entry_ids.map(String).includes(String(e.id)));
  const q = String(state.collectionSearch || '').trim().toLowerCase();
  const matching = available.filter(e => !q || e.title.toLowerCase().includes(q));
  return `${heading(esc(c.name), `${entries.length} ${entries.length === 1 ? 'title' : 'titles'} in this collection.`, `<button class="btn btn-subtle" data-view-link="collections">← Collections</button>`)}
  <div class="library-controls">
    <div class="library-toolbar">
      <label class="filter-search collection-picker">
        <span aria-hidden="true">＋</span>
        <input id="collection-title-filter" value="${esc(state.collectionSearch || '')}" placeholder="Filter your library to add a title to this collection…" aria-label="Filter library titles">
      </label>
      <button class="btn btn-subtle" id="new-collection">＋ New collection</button>
    </div>
    ${available.length ? `<div class="collection-add-strip">${matching.slice(0, 8).map(e => `<button type="button" class="filter-chip" data-add-to-this-collection="${esc(e.id)}">＋ ${esc(e.title)}</button>`).join('') || '<span class="row-sub">No matching titles remaining to add.</span>'}</div>` : ''}
  </div>
  ${entries.length
    ? `<div class="card-grid">${entries.map(e => card(e, c.id)).join('')}</div>`
    : `<div class="library-empty"><img class="mascot-inline" src="./mascots/sleepy.png" alt=""><h3>This collection is ready.</h3><p>Pick any title above to add it to this shelf.</p></div>`}`;
}

function eligibleSurpriseCandidates() {
  const min = Number(state.surpriseMinimum || 0);
  const nonCompleted = state.entries.filter(e =>
    e.status !== 'completed'
    && (state.surpriseMedia === 'all' || e.media === state.surpriseMedia)
    && (state.surpriseGenre === 'all' || (e.genres || []).includes(state.surpriseGenre))
    && (min <= 0 || (e.rating != null && Number(e.rating) >= min))
  );
  if (state.surprisePrioritizePlanning) {
    const planned = nonCompleted.filter(e => e.status === 'planning');
    if (planned.length) return planned;
  }
  return nonCompleted;
}

async function pickSurpriseTitle() {
  const candidates = eligibleSurpriseCandidates();
  if (candidates.length && !state.surpriseIncludeDiscover) {
    const fresh = candidates.filter(x => !state.surpriseSeen.includes(String(x.id)));
    const pool = fresh.length ? fresh : candidates;
    const picked = pool[Math.floor(Math.random() * pool.length)];
    state.surprisePick = picked.id;
    state.surpriseExternalPick = null;
    state.surpriseSeen = fresh.length ? [...state.surpriseSeen, String(picked.id)] : [String(picked.id)];
    state.view = 'surprise';
    state.detail = null;
    render();
    return;
  }

  if (state.surpriseIncludeDiscover || !candidates.length) {
    try {
      const targetMedia = state.surpriseMedia === 'all' ? (Math.random() < 0.5 ? 'anime' : 'manhwa') : state.surpriseMedia;
      const genreArg = state.surpriseGenre !== 'all' ? `&genre=${encodeURIComponent(state.surpriseGenre)}` : '';
      const discover = await api(`/api/discover?media=${targetMedia}${genreArg}`);
      const existingIds = new Set(state.entries.map(e => String(e.external_id || '')).filter(Boolean));
      const min = Number(state.surpriseMinimum || 0);
      const pool = [...(discover.matched || []), ...(discover.trending || []), ...(discover.popular || []), ...(discover.hiddenGems || [])]
        .filter(item =>
          !existingIds.has(String(item.external_id))
          && (state.surpriseGenre === 'all' || (item.genres || []).includes(state.surpriseGenre))
          && (min <= 0 || (item.external_rating != null && Number(item.external_rating) >= min))
        );
      const fresh = pool.filter(item => !state.surpriseSeen.includes(`ext:${item.external_id}`));
      const pickPool = fresh.length ? fresh : pool;
      if (pickPool.length) {
        const picked = pickPool[Math.floor(Math.random() * pickPool.length)];
        state.surpriseExternalPick = picked;
        state.surprisePick = null;
        state.surpriseSeen = fresh.length ? [...state.surpriseSeen, `ext:${picked.external_id}`] : [`ext:${picked.external_id}`];
        state.view = 'surprise';
        state.detail = null;
        render();
        return;
      }
    } catch { /* Fall through to library or empty state. */ }
  }

  state.surprisePick = null;
  state.surpriseExternalPick = null;
  state.view = 'surprise';
  state.detail = null;
  render();
}

function surpriseView() {
  const nonCompleted = state.entries.filter(e => e.status !== 'completed');
  const genres = [...new Set(nonCompleted.flatMap(e => e.genres || []))].sort();
  const candidates = eligibleSurpriseCandidates();
  const picked = candidates.find(e => String(e.id) === String(state.surprisePick)) || null;
  const extPicked = state.surpriseExternalPick;
  const shown = picked || extPicked;

  return `${heading('Surprise me', 'Find your next anime or manhwa — skipping titles you have already completed.')}
  <section class="detail-box surprise-controls">
    <label>Format<select id="surprise-media">
      <option value="all" ${state.surpriseMedia === 'all' ? 'selected' : ''}>Anime or manhwa</option>
      <option value="anime" ${state.surpriseMedia === 'anime' ? 'selected' : ''}>Anime</option>
      <option value="manhwa" ${state.surpriseMedia === 'manhwa' ? 'selected' : ''}>Manhwa</option>
    </select></label>
    <label>Genre<select id="surprise-genre">
      <option value="all">Any genre</option>
      ${genres.map(g => `<option value="${esc(g)}" ${state.surpriseGenre === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
    </select></label>
    <label>Minimum rating<select id="surprise-minimum">
      <option value="0" ${Number(state.surpriseMinimum) === 0 ? 'selected' : ''}>Any rating</option>
      ${[5, 6, 7, 8, 9].map(n => `<option value="${n}" ${Number(state.surpriseMinimum) === n ? 'selected' : ''}>${n}+ / 10</option>`).join('')}
    </select></label>
    <label class="check-row"><input id="surprise-prioritize" type="checkbox" ${state.surprisePrioritizePlanning ? 'checked' : ''}> Prioritize Plan to Watch / Read</label>
    <label class="check-row"><input id="surprise-discover-mode" type="checkbox" ${state.surpriseIncludeDiscover ? 'checked' : ''}> Discover new titles</label>
    <button class="btn btn-primary" data-random>✦ Generate recommendation</button>
  </section>
  ${shown ? `<section class="surprise-result">
    ${shown.cover ? `<img src="${esc(shown.cover)}" alt="Cover for ${esc(shown.title)}">` : '<div class="public-title-placeholder">✦</div>'}
    <div>
      <p class="eyebrow">${extPicked ? `EXTERNAL ${shown.media === 'anime' ? 'ANIME' : 'MANHWA'} DISCOVERY` : `${statusLabel(shown.status, shown.media).toUpperCase()}`}</p>
      <h2>${esc(shown.title)}</h2>
      <p>${esc(shown.description || 'A story ready for your next session.')}</p>
      <div class="detail-meta">
        ${shown.year ? `<span>${shown.year}</span>` : ''}
        ${shown.total ? `<span>${shown.total} ${shown.media === 'anime' ? 'eps' : 'ch.'}</span>` : ''}
        ${shown.rating != null ? `<span>★ ${Number(shown.rating).toFixed(1)} yours</span>` : ''}
        ${shown.external_rating != null ? `<span>AniList ${Number(shown.external_rating).toFixed(1)}</span>` : ''}
        ${(shown.genres || []).slice(0, 5).map(g => `<span class="detail-tag">${esc(g)}</span>`).join('')}
      </div>
      <div class="detail-actions">
        ${extPicked
          ? `<button class="btn btn-primary" data-add-surprise-external>＋ Add to library</button>`
          : `<button class="btn btn-primary" data-detail="${esc(shown.id)}">Open title</button>
             ${shown.status === 'planning' ? `<button class="btn btn-subtle" data-quick-status="${esc(shown.id)}" data-status="current">Start ${shown.media === 'anime' ? 'watching' : 'reading'}</button>` : ''}`}
        <button class="btn btn-glass" data-random>✦ Pick another</button>
      </div>
    </div>
  </section>` : `<div class="library-empty">
    <img class="mascot-inline" src="./mascots/curious.png" alt="">
    <h3>${candidates.length ? `${candidates.length} non-completed titles match your filters.` : 'No eligible titles matched those filters.'}</h3>
    <p>${candidates.length ? 'Click “Generate recommendation” to pick one at random.' : 'Widen your genre/rating filter, enable “Discover new titles”, or add titles to your Plan to Watch / Read list.'}</p>
    <div class="detail-actions">
      <button class="btn btn-primary" data-random>✦ Try Surprise me</button>
      <button class="btn btn-subtle" data-view-link="planning">Browse Plan to Watch / Read</button>
    </div>
  </div>`}`;
}

function card(e, collectionId = '') {
  const pct = e.total ? Math.max(0, Math.min(100, 100 * (e.progress || 0) / e.total)) : 0;
  const isPlanningView = state.view === 'planning';
  return `<article class="title-card">
    <div class="cover-wrap">
      ${e.cover ? `<img class="cover-art" src="${esc(e.cover)}" alt="Cover for ${esc(e.title)}" loading="lazy" width="360" height="510" data-detail="${esc(e.id)}">` : `<div class="cover-placeholder" data-detail="${esc(e.id)}">${esc(e.title)}</div>`}
      <div class="cover-vignette"></div>
      <div class="cover-badges">
        ${e.rating != null ? `<span class="card-rating">★ ${Number(e.rating).toFixed(1)}</span>` : `<span class="format-pill">${e.media === 'anime' ? 'Anime' : 'Manhwa'}</span>`}
        <button class="card-heart ${e.favorite ? 'on' : ''}" data-favorite="${esc(e.id)}" aria-label="${e.favorite ? 'Remove from' : 'Add to'} favorites">${e.favorite ? '♥' : '♡'}</button>
      </div>
      <div class="cover-actions">
        <button data-edit="${esc(e.id)}" aria-label="Edit ${esc(e.title)}">Edit</button>
        ${e.status === 'current' ? `<button data-progress="${esc(e.id)}" data-delta="1">+ ${e.media === 'anime' ? 'Ep' : 'Ch'}</button>` : ''}
        ${isPlanningView ? `<button data-quick-status="${esc(e.id)}" data-status="current">Start</button>` : ''}
        ${collectionId ? `<button data-remove-from-collection="${esc(collectionId)}/${esc(e.id)}">Remove</button>` : ''}
      </div>
      ${(e.genres || []).slice(0, 2).length ? `<div class="cover-tags">${(e.genres || []).slice(0, 2).map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    </div>
    <div class="card-info">
      <div class="card-title" data-detail="${esc(e.id)}">${esc(e.title)}</div>
      <div class="card-meta"><span>${statusLabel(e.status, e.media)}</span>${e.rating != null ? `<span class="card-rating-text">${Number(e.rating).toFixed(1)} / 10</span>` : ''}</div>
      ${e.status === 'current' ? `<div class="card-progress"><span style="width:${pct}%"></span></div><div class="card-meta"><span>${e.progress || 0} ${e.media === 'anime' ? 'episodes' : 'chapters'}</span><span>${e.total ?? '?'}</span></div>` : ''}
    </div>
  </article>`;
}

function dashboard() {
  const s = stats();
  const name = esc(state.user?.displayName || state.user?.username || 'there');
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const current = sorted(state.entries.filter(e => e.status === 'current')).slice(0, 5);
  const recent = [...state.entries].sort((a, b) => String(b.created_at || b.id).localeCompare(String(a.created_at || a.id))).slice(0, 6);
  const completed = sorted(state.entries.filter(e => e.status === 'completed')).slice(0, 5);
  const featured = current[0] || state.entries.find(e => e.favorite) || sorted(state.entries)[0];
  const plans = state.entries.some(e => e.status === 'planning');

  const shelf = (title, list, view, sub = '') => `<section class="shelf-section">
    <div class="section-row"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div><button class="quiet-link" data-view-link="${view}">See all <span aria-hidden="true">↗</span></button></div>
    ${list.length ? `<div class="shelf-track">${list.map(e => card(e)).join('')}</div>` : `<div class="shelf-empty"><span class="shelf-empty-icon">✦</span><div><strong>A little room for a new favorite.</strong><p>Add a title and it will find a home here.</p></div><button class="btn btn-subtle" id="library-add">Add a title</button></div>`}
  </section>`;

  return `<section class="welcome-row">
    <div><p class="eyebrow">YOUR STORY ARCHIVE</p><h1>${greeting}, ${name}.</h1><p>Your next chapter is right where you left it.</p></div>
    <div class="welcome-actions">${plans ? '<button class="btn btn-glass" data-random><span>✦</span> Surprise me</button>' : ''}<button class="btn btn-primary" id="add-open">＋ Add a title</button></div>
  </section>
  ${featured ? `<section class="feature-banner">
    ${featured.cover ? `<img class="feature-image" src="${esc(featured.cover)}" alt="" width="960" height="540">` : ''}
    <div class="feature-veil"></div>
    <div class="feature-copy">
      <span class="feature-kicker"><i></i>${featured.status === 'current' ? 'CONTINUE YOUR STORY' : featured.favorite ? 'A FAVORITE FROM YOUR LIBRARY' : 'RECENTLY ADDED TO YOUR LIBRARY'}</span>
      <h2>${esc(featured.title)}</h2>
      <p>${esc(featured.description || 'A story in your collection, ready whenever you are.')}</p>
      <div class="feature-meta">${featured.rating != null ? `<span class="feature-rating">★ ${Number(featured.rating).toFixed(1)}</span>` : ''}${featured.media === 'anime' ? 'Anime' : 'Manhwa'}${featured.year ? `<span>${featured.year}</span>` : ''}</div>
      <div class="feature-actions"><button class="btn btn-primary" data-detail="${esc(featured.id)}">View title</button>${featured.status === 'current' ? `<button class="btn btn-glass" data-progress="${esc(featured.id)}" data-delta="1">+ Log ${featured.media === 'anime' ? 'episode' : 'chapter'}</button>` : ''}</div>
    </div>
    ${featured.status === 'current' ? `<div class="feature-progress"><div><span>Your progress</span><strong>${featured.progress || 0}<small> / ${featured.total ?? '?'}</small></strong></div><div class="progress-track"><i style="width:${featured.total ? Math.max(0, Math.min(100, 100 * (featured.progress || 0) / featured.total)) : 0}%"></i></div><span>${featured.media === 'anime' ? 'episodes watched' : 'chapters read'}</span></div>` : ''}
  </section>` : `<section class="feature-banner feature-empty">
    <div class="feature-copy"><span class="feature-kicker"><i></i>THE FIRST PAGE</span><h2>Your next favorite<br>starts here.</h2><p>Keep the stories you love in one thoughtful little space.</p><button class="btn btn-primary" id="hero-add">＋ Find your first title</button></div>
    <div class="empty-orbit" aria-hidden="true"><span>✦</span><i></i></div>
  </section>`}
  <section class="stat-ribbon">
    <div class="stat-card stat-violet"><span class="stat-icon"><svg viewBox="0 0 24 24"><path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5"/></svg></span><div><div class="stat-value">${s.anime}<small> anime</small> · ${s.manhwa}<small> manhwa</small></div><div class="stat-name">Titles collected (${s.total})</div></div></div>
    <div class="stat-card stat-blue"><span class="stat-icon"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg></span><div><div class="stat-value">${s.animeCompleted}<small> A</small> · ${s.manhwaCompleted}<small> M</small></div><div class="stat-name">Completed independently</div></div></div>
    <div class="stat-card stat-pink"><span class="stat-icon"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span><div><div class="stat-value">${s.episodes}<small> eps</small> · ${s.chapters}<small> ch</small></div><div class="stat-name">Episodes &amp; chapters</div></div></div>
    <div class="stat-card stat-ice"><span class="stat-icon"><svg viewBox="0 0 24 24"><path d="m12 2 2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z"/></svg></span><div><div class="stat-value">${s.avg}<small>/ 10</small></div><div class="stat-name">Average rating</div></div></div>
  </section>
  ${shelf('Currently watching & reading', current, 'current', 'Your place is saved automatically.')}
  ${shelf('Recently added', recent, 'library')}
  ${shelf('Recently completed', completed, 'completed', 'Stories you have reached the end of.')}`;
}

function collectionDropdownHtml(entryId) {
  const q = String(state.collectionSearch || '').trim().toLowerCase();
  const cols = state.collections.filter(c => !q || c.name.toLowerCase().includes(q));
  const assignedCount = state.collections.filter(c => (c.entry_ids || []).map(String).includes(String(entryId))).length;
  return `<div class="collection-dropdown-wrap">
    <button type="button" class="btn btn-glass" id="toggle-collection-dropdown" aria-expanded="${state.collectionDropdownOpen ? 'true' : 'false'}">
      ＋ Collections ${assignedCount ? `<span class="mini-count">${assignedCount}</span>` : ''}
    </button>
    ${state.collectionDropdownOpen ? `<div class="collection-dropdown-menu" role="dialog" aria-label="Add to collection">
      <input id="dropdown-collection-search" class="dropdown-search" type="search" value="${esc(state.collectionSearch || '')}" placeholder="Search collections…">
      <div class="collection-dropdown-list">
        ${cols.map(c => {
          const selected = (c.entry_ids || []).map(String).includes(String(entryId));
          const thumb = c.entry_ids.map(id => state.entries.find(e => String(e.id) === String(id))?.cover).find(Boolean);
          return `<button type="button" class="collection-option ${selected ? 'selected' : ''}" data-toggle-collection="${esc(c.id)}" data-entry="${esc(entryId)}">
            ${thumb ? `<img src="${esc(thumb)}" alt="">` : '<span class="collection-option-dot">✦</span>'}
            <span class="collection-option-copy"><strong>${esc(c.name)}</strong><small>${c.entry_ids.length} ${c.entry_ids.length === 1 ? 'title' : 'titles'}</small></span>
            <span class="collection-check">${selected ? '✓ Added' : '+ Add'}</span>
          </button>`;
        }).join('') || '<p class="empty-note">No collections match.</p>'}
      </div>
      <form id="inline-collection-form" class="inline-collection-create">
        <input id="inline-collection-name" required maxlength="80" placeholder="New collection name…">
        <button class="btn btn-primary">Create</button>
      </form>
    </div>` : ''}
  </div>`;
}

function detailView(e) {
  if (!e) return '';
  const spoiler = (content, flag) => flag && content
    ? `<details class="spoiler"><summary>Reveal spoiler</summary><p>${esc(content)}</p></details>`
    : `<p>${content ? esc(content) : '<span class="row-sub">Nothing written yet.</span>'}</p>`;
  const updatedAt = e.updated_at?.endsWith('Z') ? e.updated_at : `${e.updated_at || ''}Z`;
  const pct = e.total ? Math.max(0, Math.min(100, Math.round(100 * (e.progress || 0) / e.total))) : null;
  const relStatus = releaseStatusLabel(e.release_status);
  const ongoing = e.release_status === 'RELEASING' || e.total == null;

  return `<article class="detail detail-redesign">
    <section class="detail-hero">
      ${e.cover ? `<img class="detail-backdrop" src="${esc(e.cover)}" alt="" width="1200" height="600">` : ''}
      <div class="detail-veil"></div>
      <div class="detail-content">
        <button class="back-link" data-view-link="library">← Back to library</button>
        <div class="detail-feature">
          ${e.cover ? `<img class="detail-cover" src="${esc(e.cover)}" alt="Cover for ${esc(e.title)}" width="360" height="510">` : `<div class="detail-cover cover-placeholder">${esc(e.title)}</div>`}
          <div class="detail-main">
            <p class="eyebrow">${e.media === 'anime' ? 'ANIME' : 'MANHWA'} <span class="detail-dot">✦</span> ${statusLabel(e.status, e.media)}${relStatus ? ` · ${esc(relStatus)}` : ''}</p>
            <h1>${esc(e.title)}</h1>
            <p class="alt-title">${(e.alt_titles || []).filter(a => a !== e.title).map(esc).join(' · ')}</p>
            <div class="detail-meta">
              ${e.year ? `<span>${e.year}</span>` : ''}
              ${e.creator ? `<span>${esc(e.creator)}</span>` : ''}
              ${e.publishers ? `<span>${esc(e.publishers)}</span>` : ''}
              ${e.external_id ? `<span>Source: ${esc(e.source_name || 'External API')}</span>` : '<span>Manual entry</span>'}
            </div>
            <p class="detail-description">${esc(e.description || 'No description added yet.')}</p>
            <div class="detail-meta">${(e.genres || []).concat(e.tags || []).map(t => `<span class="detail-tag">${esc(t)}</span>`).join('')}</div>
            <div class="detail-actions">
              <button class="btn btn-primary" data-edit="${esc(e.id)}">Edit title</button>
              <button class="btn btn-glass" data-favorite="${esc(e.id)}">${e.favorite ? '♥ In your favorites' : '♡ Add to favorites'}</button>
              ${collectionDropdownHtml(e.id)}
              <button class="text-button danger" data-delete="${esc(e.id)}">Delete title</button>
            </div>
          </div>
          <div class="personal-score">
            <span>YOUR RATING</span>
            <strong>${e.rating != null ? Number(e.rating).toFixed(1) : '—'}</strong>
            <small>/ 10</small>
            <div class="score-stars">${e.rating != null ? '★ ★ ★ ★ ★' : 'Not rated yet'}</div>
          </div>
        </div>
      </div>
    </section>
    <div class="detail-grid detail-grid-redesign">
      <section class="detail-box progress-box">
        <div class="section-row">
          <h2>Your progress</h2>
          <span class="status-orb">${statusLabel(e.status, e.media)}</span>
        </div>
        ${pct != null ? `<div class="detail-progress-bar"><div class="card-progress"><span style="width:${pct}%"></span></div><small>${e.progress || 0} / ${e.total} (${pct}%)${ongoing ? ' · Ongoing series' : ''}</small></div>` : `<p class="row-sub" style="margin-bottom:10px">${e.progress || 0} ${e.media === 'anime' ? 'episodes' : 'chapters'} logged · Total unknown (ongoing or unverified)</p>`}
        <div class="detail-fields">
          <div class="field"><label>Status<select data-save="${esc(e.id)}" data-field="status">${Object.entries(statusNames).map(([k, v]) => `<option value="${k}" ${e.status === k ? 'selected' : ''}>${k === 'planning' ? planLabel(e.media) : v}</option>`).join('')}</select></label></div>
          <div class="field"><label>Your rating / 10<input data-save="${esc(e.id)}" data-field="rating" type="number" min="0" max="10" step="0.1" value="${e.rating ?? ''}" placeholder="Not rated"></label></div>
          <div class="field"><label>${e.media === 'anime' ? 'Episodes watched' : 'Chapters read'}<input data-save="${esc(e.id)}" data-field="progress" type="number" min="0" ${e.total != null ? `max="${e.total}"` : ''} value="${e.progress || 0}"></label></div>
          <div class="field"><label>Total ${e.media === 'anime' ? 'episodes' : 'chapters'}<input data-save="${esc(e.id)}" data-field="total" type="number" min="0" value="${e.total ?? ''}" ${e.external_id ? 'disabled title="Managed by metadata source"' : ''} placeholder="Unknown"></label></div>
          <div class="field"><label>Started<input data-save="${esc(e.id)}" data-field="started" type="date" value="${esc(e.started || '')}"></label></div>
          <div class="field"><label>Completed<input data-save="${esc(e.id)}" data-field="completed" type="date" value="${esc(e.completed || '')}"></label></div>
          ${e.media === 'manhwa' ? `<div class="field editor-wide"><label>Where you read it<input data-save="${esc(e.id)}" data-field="reading_url" type="url" value="${esc(e.reading_url || '')}" placeholder="https://…"></label></div>` : ''}
        </div>
        <p id="detail-inline-error" class="form-error" role="alert"></p>
      </section>
      <section class="detail-box review-box"><div class="section-row"><h2>Your review</h2><button class="text-button" data-edit="${esc(e.id)}">Edit</button></div>${spoiler(e.review, e.review_spoiler)}</section>
      <section class="detail-box"><div class="section-row"><h2>Personal notes</h2><button class="text-button" data-edit="${esc(e.id)}">Edit</button></div>${spoiler(e.notes, e.notes_spoiler)}</section>
      <section class="detail-box"><div class="section-row"><h2>About this title</h2><span class="row-sub">Last updated ${new Date(updatedAt).toLocaleDateString()}</span></div><p>${e.creator ? `Creator/Studio: ${esc(e.creator)}<br>` : ''}${e.publishers ? `Publisher: ${esc(e.publishers)}<br>` : ''}${relStatus ? `Release status: ${esc(relStatus)}<br>` : ''}${e.year || 'Year not set'} · ${e.media === 'anime' ? 'Anime' : 'Manhwa'}</p></section>
    </div>
  </article>`;
}

async function load() {
  const [me, lib, cols] = await Promise.all([api('/api/me'), api('/api/library'), api('/api/collections')]);
  state.user = me.user;
  state.entries = lib.entries;
  state.collections = cols.collections;
  if (usingLocalBackend) {
    state.notifications = [];
  } else {
    const [notifRes, convRes] = await Promise.allSettled([
      api('/api/social/notifications'),
      api('/api/messages/conversations')
    ]);
    state.notifications = notifRes.status === 'fulfilled' ? (notifRes.value.notifications || []) : [];
    state.platform.conversations = convRes.status === 'fulfilled' ? (convRes.value.conversations || []) : [];
  }
  restoreRoute(false);
  if (['community', 'messages', 'discover', 'profile', 'notifications', 'admin'].includes(state.view)) {
    try { state.platformError = ''; await loadPlatformView(state.view, state); }
    catch (error) { state.platformError = error.message; }
  }
  render();
}

const pageViews = new Set([
  'dashboard', 'library', 'anime', 'manhwa', 'current', 'completed', 'planning',
  'surprise', 'favorites', 'collections', 'statistics', 'community', 'messages',
  'discover', 'profile', 'notifications', 'admin'
]);

function restoreRoute(shouldRender = true) {
  const [route, routeId] = decodeURIComponent(location.hash.slice(1)).split('/');
  if (route === 'title' && routeId) {
    state.detail = state.entries.find(entry => String(entry.id) === routeId) || null;
    state.collection = null;
    state.view = state.detail ? 'detail' : 'dashboard';
  } else if (route === 'collection' && routeId) {
    state.collection = state.collections.find(item => String(item.id) === routeId) || null;
    state.detail = null;
    state.view = 'collections';
  } else if (route === 'profile') {
    state.profileId = routeId || state.user?.id;
    state.view = 'profile';
    state.detail = null;
    state.collection = null;
  } else if (pageViews.has(route)) {
    state.view = route;
    state.detail = null;
    state.collection = null;
  } else if (!route) {
    state.view = 'dashboard';
    state.detail = null;
    state.collection = null;
  }
  if (shouldRender && state.user) render();
}

function syncRoute() {
  const route = state.view === 'detail' && state.detail
    ? `title/${encodeURIComponent(state.detail.id)}`
    : state.view === 'collections' && state.collection
      ? `collection/${encodeURIComponent(state.collection.id)}`
      : state.view === 'profile' && state.profileId && state.profileId !== state.user?.id
        ? `profile/${encodeURIComponent(state.profileId)}`
        : state.view;
  const hash = `#${route}`;
  if (location.hash !== hash) history.pushState(null, '', hash);
}

window.addEventListener('hashchange', async () => {
  restoreRoute(false);
  if (state.user && ['community', 'messages', 'discover', 'profile', 'notifications', 'admin'].includes(state.view)) {
    try { state.platformError = ''; await loadPlatformView(state.view, state); }
    catch (error) { state.platformError = error.message; toast(error.message); }
  }
  if (state.user) render();
});

function closeMobileNav() {
  $('#sidebar')?.classList.remove('open');
  $('#sidebar-backdrop')?.classList.add('hidden');
  $('#mobile-nav-toggle')?.setAttribute('aria-expanded', 'false');
}

function openMobileNav() {
  $('#sidebar')?.classList.add('open');
  $('#sidebar-backdrop')?.classList.remove('hidden');
  $('#mobile-nav-toggle')?.setAttribute('aria-expanded', 'true');
}

$('#mobile-nav-toggle')?.addEventListener('click', () => {
  if ($('#sidebar')?.classList.contains('open')) closeMobileNav();
  else openMobileNav();
});
$('#mobile-nav-close')?.addEventListener('click', closeMobileNav);
$('#sidebar-backdrop')?.addEventListener('click', closeMobileNav);

function showAuth() {
  state.user = null;
  $('#app-loading').classList.add('hidden');
  $('#app').classList.add('hidden');
  $('#auth-screen').classList.remove('hidden');
  $('#auth-title').textContent = state.authMode === 'signin' ? 'Welcome back' : 'Create your account';
  $('#auth-caption').textContent = state.authMode === 'signin'
    ? 'Pick up where your last story left off.'
    : 'Choose a unique username, display name, email, and password.';
  $('#auth-submit').textContent = state.authMode === 'signin' ? 'Sign in' : 'Create account';
  $('#auth-pass').autocomplete = state.authMode === 'signin' ? 'current-password' : 'new-password';
  $('#auth-username-row').classList.toggle('hidden', !usingLocalBackend && state.authMode !== 'signup');
  $('#auth-displayname-row').classList.toggle('hidden', usingLocalBackend || state.authMode !== 'signup');
  $('#auth-email-row').classList.toggle('hidden', usingLocalBackend);
  $('#auth-user').required = usingLocalBackend || state.authMode === 'signup';
  $('#auth-displayname').required = !usingLocalBackend && state.authMode === 'signup';
  $('#auth-email').required = !usingLocalBackend;
  $('#auth-reset').classList.toggle('hidden', usingLocalBackend || state.authMode !== 'signin');
  $('#google-signin').classList.toggle('hidden', usingLocalBackend);
  $('#auth-error').textContent = '';
  $('#auth-submit').disabled = !firebaseReady;
  $('#google-signin').disabled = !firebaseReady;
  $('#auth-switch').textContent = state.authMode === 'signin' ? 'New here? Create an account' : 'Already have an account? Sign in';
}

$('#auth-form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = $('#auth-submit');
  btn.disabled = true;
  $('#auth-error').textContent = '';
  try {
    await api(`/api/auth/${state.authMode}`, {
      method: 'POST',
      body: JSON.stringify({
        username: $('#auth-user').value,
        displayName: $('#auth-displayname').value,
        email: $('#auth-email').value,
        password: $('#auth-pass').value
      })
    });
    await load();
  } catch (e) {
    $('#auth-error').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
});

$('#auth-switch').onclick = () => {
  state.authMode = state.authMode === 'signin' ? 'signup' : 'signin';
  showAuth();
};

$('#auth-reset').onclick = async () => {
  try {
    await resetPassword($('#auth-email').value);
    $('#auth-error').textContent = 'Password reset instructions are on the way if that email has an account.';
  } catch (error) {
    $('#auth-error').textContent = error.message;
  }
};

$('#google-signin').onclick = async () => {
  const button = $('#google-signin');
  button.disabled = true;
  try {
    await signInWithGoogle();
    await load();
  } catch (error) {
    $('#auth-error').textContent = error.message;
  } finally {
    button.disabled = !firebaseReady;
  }
};

async function init() {
  try {
    if (!firebaseReady) {
      showAuth();
      $('#auth-error').textContent = firebaseSetupError;
      return;
    }
    const user = await waitForAuth();
    if (!user) {
      state.authMode = 'signin';
      showAuth();
      return;
    }
    await load();
  } catch (error) {
    showAuth();
    $('#auth-error').textContent = error.message;
  }
}
init();

$('#navigation').addEventListener('click', e => {
  const b = e.target.closest('[data-view]');
  if (b) {
    state.view = b.dataset.view;
    state.detail = null;
    state.collection = null;
    state.filterTag = '';
    state.collectionDropdownOpen = false;
    if (state.view === 'profile') state.profileId = state.user.id;
    state.platformError = '';
    closeMobileNav();
    loadPlatformView(state.view, state)
      .then(render)
      .catch(error => { state.platformError = error.message; render(); toast(error.message); });
  }
});

document.addEventListener('click', async e => {
  if (e.target.closest('[data-random]')) {
    closeMobileNav();
    await pickSurpriseTitle();
    return;
  }
  if (e.target.closest('[data-add-surprise-external]') && state.surpriseExternalPick) {
    const rec = state.surpriseExternalPick;
    state.editId = null;
    fillEditor({ ...rec, status: 'planning', progress: 0, genres: rec.genres || [], tags: [], alt_titles: rec.alt_titles || [] });
    $('#lookup-panel').classList.add('hidden');
    $('#modal-title').textContent = 'Add recommended title';
    $('#editor').classList.remove('hidden');
    titleDialog.showModal();
    return;
  }
  if (e.target.closest('[data-retry-platform]')) {
    state.platformError = '';
    try { await loadPlatformView(state.view, state); }
    catch (error) { state.platformError = error.message; }
    render();
    return;
  }
  const discoverAdd = e.target.closest('[data-add-discover]');
  if (discoverAdd) {
    const targetId = discoverAdd.dataset.addDiscover;
    const allRecommendations = Object.values(state.platform.recommendations || {}).flatMap(section => [
      ...(section?.matched || []),
      ...(section?.similar || []),
      ...(section?.trending || []),
      ...(section?.popular || []),
      ...(section?.topRated || []),
      ...(section?.recent || []),
      ...(section?.hiddenGems || [])
    ]);
    const recommendation = allRecommendations.find(item => String(item.external_id) === targetId);
    if (recommendation) {
      state.editId = null;
      fillEditor({ ...recommendation, status: 'planning', progress: 0, genres: recommendation.genres || [], tags: [], alt_titles: recommendation.alt_titles || [] });
      $('#lookup-panel').classList.add('hidden');
      $('#modal-title').textContent = 'Add recommended title';
      $('#editor').classList.remove('hidden');
      titleDialog.showModal();
    }
    return;
  }
  if (await handlePlatformClick(e, state, async (reload = true) => { if (reload) await loadPlatformView(state.view, state); render(); }, toast)) return;

  if (e.target.closest('#toggle-collection-dropdown')) {
    state.collectionDropdownOpen = !state.collectionDropdownOpen;
    render();
    if (state.collectionDropdownOpen) $('#dropdown-collection-search')?.focus();
    return;
  }
  if (state.collectionDropdownOpen && !e.target.closest('.collection-dropdown-wrap')) {
    state.collectionDropdownOpen = false;
    render();
  }
  const toggleCol = e.target.closest('[data-toggle-collection]');
  if (toggleCol) {
    const colId = toggleCol.dataset.toggleCollection;
    const entryId = toggleCol.dataset.entry;
    const col = state.collections.find(c => String(c.id) === String(colId));
    if (!col) return;
    const already = (col.entry_ids || []).map(String).includes(String(entryId));
    if (already) {
      toast('Already in this collection');
      return;
    }
    try {
      const nextIds = [...(col.entry_ids || []), entryId];
      await api(`/api/collections/${col.id}`, { method: 'PATCH', body: JSON.stringify({ entry_ids: nextIds }) });
      col.entry_ids = nextIds;
      render();
      toast(`Added to "${col.name}"`);
    } catch (err) { toast(err.message); }
    return;
  }

  const addToColBtn = e.target.closest('[data-add-to-this-collection]');
  if (addToColBtn && state.collection) {
    const entryId = addToColBtn.dataset.addToThisCollection;
    if (state.collection.entry_ids.map(String).includes(String(entryId))) {
      toast('That title is already in this collection.');
      return;
    }
    try {
      const nextIds = [...state.collection.entry_ids, entryId];
      await api(`/api/collections/${state.collection.id}`, { method: 'PATCH', body: JSON.stringify({ entry_ids: nextIds }) });
      state.collection.entry_ids = nextIds;
      render();
      toast('Added to collection');
    } catch (err) { toast(err.message); }
    return;
  }

  const removeFromColBtn = e.target.closest('[data-remove-from-collection]');
  if (removeFromColBtn) {
    const [colId, entryId] = removeFromColBtn.dataset.removeFromCollection.split('/');
    const col = state.collections.find(c => String(c.id) === String(colId));
    if (!col) return;
    try {
      const nextIds = col.entry_ids.filter(id => String(id) !== String(entryId));
      await api(`/api/collections/${col.id}`, { method: 'PATCH', body: JSON.stringify({ entry_ids: nextIds }) });
      col.entry_ids = nextIds;
      if (String(state.collection?.id) === String(col.id)) state.collection = col;
      render();
      toast('Removed from collection');
    } catch (err) { toast(err.message); }
    return;
  }

  const quickStatus = e.target.closest('[data-quick-status]');
  if (quickStatus) {
    try {
      const id = quickStatus.dataset.quickStatus;
      const nextStatus = quickStatus.dataset.status;
      await save(id, { status: nextStatus });
      toast(nextStatus === 'current' ? 'Moved to In progress' : 'Status updated');
    } catch (err) { toast(err.message); }
    return;
  }

  const d = e.target.closest('[data-detail]');
  if (d) {
    state.detail = state.entries.find(x => String(x.id) === d.dataset.detail);
    state.collectionDropdownOpen = false;
    state.view = 'detail';
    render();
    return;
  }
  const v = e.target.closest('[data-view-link]');
  if (v) {
    state.view = v.dataset.viewLink;
    state.detail = null;
    state.collection = null;
    state.collectionDropdownOpen = false;
    render();
    return;
  }
  const p = e.target.closest('[data-progress]');
  if (p) {
    const x = state.entries.find(z => String(z.id) === p.dataset.progress);
    if (x) {
      try {
        await save(x.id, { progress: (x.progress || 0) + Number(p.dataset.delta) });
        toast('Progress saved');
      } catch (err) { toast(err.message); }
    }
    return;
  }
  const f = e.target.closest('[data-favorite]');
  if (f) {
    const x = state.entries.find(z => String(z.id) === f.dataset.favorite);
    if (x) {
      try {
        await save(x.id, { favorite: !x.favorite });
        toast(x.favorite ? 'Removed from favorites' : 'Added to favorites');
      } catch (err) { toast(err.message); }
    }
    return;
  }
  const ed = e.target.closest('[data-edit]');
  if (ed) {
    openEditor(state.entries.find(x => String(x.id) === ed.dataset.edit));
    return;
  }
  const del = e.target.closest('[data-delete]');
  if (del) {
    if (confirm('Delete this title and its personal tracking?')) {
      try {
        await api(`/api/library/${del.dataset.delete}`, { method: 'DELETE' });
        state.entries = state.entries.filter(x => String(x.id) !== del.dataset.delete);
        state.detail = null;
        state.view = 'library';
        render();
        toast('Title deleted');
      } catch (err) { toast(err.message); }
    }
    return;
  }
  if (e.target.closest('#add-open,#hero-add,#library-add')) {
    closeMobileNav();
    openAdd();
    return;
  }
  if (e.target.closest('#settings-open,#settings-open-top')) {
    closeMobileNav();
    openProfile();
    return;
  }
  if (e.target.closest('#new-collection')) {
    $('#collection-dialog').showModal();
    $('#collection-name').focus();
    return;
  }
  const oc = e.target.closest('[data-open-collection]');
  if (oc) {
    state.collection = state.collections.find(c => String(c.id) === oc.dataset.openCollection);
    state.collectionSearch = '';
    render();
    return;
  }
  const dc = e.target.closest('[data-delete-collection]');
  if (dc) {
    if (confirm('Delete this collection? Titles in your library will stay.')) {
      try {
        await api(`/api/collections/${dc.dataset.deleteCollection}`, { method: 'DELETE' });
        state.collections = state.collections.filter(c => String(c.id) !== dc.dataset.deleteCollection);
        if (String(state.collection?.id) === String(dc.dataset.deleteCollection)) state.collection = null;
        render();
        toast('Collection deleted');
      } catch (err) { toast(err.message); }
    }
    return;
  }
  const tg = e.target.closest('[data-tag]');
  if (tg) {
    state.filterTag = tg.dataset.tag;
    render();
    return;
  }
  const ex = e.target.closest('#export-data');
  if (ex) exportData();
});

$('#content').addEventListener('change', async e => {
  if (handlePlatformChange(e, state, async (reload = true) => { if (reload) await loadPlatformView(state.view, state); render(); })) return;
  const inp = e.target.closest('[data-save]');
  if (inp) {
    const id = inp.dataset.save;
    const field = inp.dataset.field;
    const currentEntry = state.entries.find(entry => String(entry.id) === String(id));
    const value = inp.type === 'number' ? (inp.value === '' ? null : Number(inp.value)) : inp.value;
    const errBox = $('#detail-inline-error');
    if (errBox) errBox.textContent = '';
    try {
      await save(id, { [field]: value });
      toast('Saved');
    } catch (err) {
      if (currentEntry) inp.value = currentEntry[field] ?? (field === 'progress' ? 0 : '');
      if (errBox) errBox.textContent = err.message;
      toast(err.message);
    }
    return;
  }
  if (e.target.id === 'filter-status') { state.filterStatus = e.target.value; render(); }
  if (e.target.id === 'filter-media') { state.filterMedia = e.target.value; render(); }
  if (e.target.id === 'sort-order') { state.sort = e.target.value; render(); }
  if (['surprise-media', 'surprise-genre', 'surprise-minimum', 'surprise-prioritize', 'surprise-discover-mode'].includes(e.target.id)) {
    state.surpriseMedia = $('#surprise-media')?.value || 'all';
    state.surpriseGenre = $('#surprise-genre')?.value || 'all';
    state.surpriseMinimum = Number($('#surprise-minimum')?.value || 0);
    state.surprisePrioritizePlanning = $('#surprise-prioritize')?.checked ?? true;
    state.surpriseIncludeDiscover = $('#surprise-discover-mode')?.checked ?? false;
    state.surprisePick = null;
    state.surpriseExternalPick = null;
    render();
  }
});

$('#content').addEventListener('input', e => {
  if (e.target.id === 'library-search') {
    state.query = e.target.value;
    render();
    const f = $('#library-search');
    f?.focus();
    f?.setSelectionRange(state.query.length, state.query.length);
  } else if (e.target.id === 'community-search') {
    state.communitySearch = e.target.value;
    render();
    const f = $('#community-search');
    f?.focus();
    f?.setSelectionRange(state.communitySearch.length, state.communitySearch.length);
  } else if (e.target.id === 'dropdown-collection-search') {
    state.collectionSearch = e.target.value;
    render();
    const f = $('#dropdown-collection-search');
    f?.focus();
    f?.setSelectionRange(state.collectionSearch.length, state.collectionSearch.length);
  } else if (e.target.id === 'collection-title-filter') {
    state.collectionSearch = e.target.value;
    render();
    const f = $('#collection-title-filter');
    f?.focus();
    f?.setSelectionRange(state.collectionSearch.length, state.collectionSearch.length);
  }
});

$('#content').addEventListener('keydown', e => {
  if (e.target.id === 'message-text' && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    e.target.closest('form')?.requestSubmit();
  }
});

$('#content').addEventListener('submit', async e => {
  if (e.target.id === 'inline-collection-form') {
    e.preventDefault();
    const nameInput = $('#inline-collection-name');
    const name = nameInput?.value.trim();
    if (!name) return;
    try {
      const created = await api('/api/collections', { method: 'POST', body: JSON.stringify({ name }) });
      if (state.detail) {
        const nextIds = [String(state.detail.id)];
        await api(`/api/collections/${created.id}`, { method: 'PATCH', body: JSON.stringify({ entry_ids: nextIds }) });
        created.entry_ids = nextIds;
      }
      state.collections.unshift(created);
      state.collectionSearch = '';
      render();
      toast(`Created "${created.name}"${state.detail ? ' & added title' : ''}`);
    } catch (err) { toast(err.message); }
    return;
  }
  if (await handlePlatformSubmit(e, state, async (reload = true) => { if (reload) await loadPlatformView(state.view, state); render(); }, toast)) return;
});

$('#global-search').addEventListener('input', e => {
  state.query = e.target.value;
  if (state.view === 'dashboard') state.view = 'library';
  render();
  const i = $('#library-search');
  if (i) {
    i.focus();
    i.setSelectionRange(i.value.length, i.value.length);
  }
});

$('#collection-form').onsubmit = async e => {
  e.preventDefault();
  try {
    const c = await api('/api/collections', { method: 'POST', body: JSON.stringify({ name: $('#collection-name').value }) });
    state.collections.unshift(c);
    $('#collection-dialog').close();
    e.target.reset();
    render();
    toast('Collection created');
  } catch (err) {
    toast(err.message);
  }
};

function renderProfileAvatarPreview(urlOrBlank) {
  const box = $('#profile-avatar-preview');
  if (!box) return;
  if (urlOrBlank) {
    box.innerHTML = `<img src="${esc(urlOrBlank)}" alt="Profile picture preview" style="width:100%;height:100%;border-radius:50%;object-fit:cover">`;
  } else {
    const name = $('#profile-username')?.value || state.user?.username || 'M';
    box.textContent = name[0].toUpperCase();
  }
}

function openProfile() {
  state.pendingAvatarFile = null;
  if (state.pendingAvatarPreviewUrl) {
    URL.revokeObjectURL(state.pendingAvatarPreviewUrl);
    state.pendingAvatarPreviewUrl = '';
  }
  $('#profile-error').textContent = '';

  const favoriteChoices = [
    ['profile-favorite-anime', 'anime', state.user.favoriteAnime || ''],
    ['profile-favorite-manhwa', 'manhwa', state.user.favoriteManhwa || '']
  ];
  for (const [id, media, selected] of favoriteChoices) {
    const current = document.getElementById(id);
    const select = document.createElement('select');
    select.id = id;
    select.add(new Option('No favorite selected', ''));
    for (const entry of state.entries.filter(item => item.media === media)) {
      select.add(new Option(`${entry.title}${entry.rating != null ? ` (★ ${Number(entry.rating).toFixed(1)})` : ''}`, entry.title));
    }
    if ([...select.options].some(option => option.value === selected)) select.value = selected;
    current.replaceWith(select);
  }
  $('#profile-username').value = state.user.username;
  $('#profile-display-name').value = state.user.displayName || state.user.username;
  $('#profile-avatar').value = state.user.avatar || '';
  $('#profile-avatar-file').value = '';
  renderProfileAvatarPreview(state.user.avatar || '');
  $('#profile-banner').value = state.user.banner || '';
  $('#profile-bio').value = state.user.bio || '';
  $('#profile-favorite-anime').value = state.user.favoriteAnime || '';
  $('#profile-favorite-manhwa').value = state.user.favoriteManhwa || '';
  $('#profile-public').checked = state.user.profilePublic !== false;
  $('#library-public').checked = state.user.libraryPublic === true;
  $('#activity-public').checked = state.user.showActivity !== false;
  $('#profile-dialog').showModal();
}

$('#profile-avatar-file').addEventListener('change', e => {
  const file = e.target.files?.[0];
  if (!file) return;
  const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  if (!allowed.includes(file.type)) {
    $('#profile-error').textContent = 'Please select a PNG, JPEG, WebP, or GIF image.';
    e.target.value = '';
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    $('#profile-error').textContent = 'Selected image is too large (max 8 MB).';
    e.target.value = '';
    return;
  }
  $('#profile-error').textContent = '';
  if (state.pendingAvatarPreviewUrl) URL.revokeObjectURL(state.pendingAvatarPreviewUrl);
  state.pendingAvatarFile = file;
  state.pendingAvatarPreviewUrl = URL.createObjectURL(file);
  renderProfileAvatarPreview(state.pendingAvatarPreviewUrl);
});

$('#profile-avatar-remove').addEventListener('click', () => {
  state.pendingAvatarFile = null;
  if (state.pendingAvatarPreviewUrl) {
    URL.revokeObjectURL(state.pendingAvatarPreviewUrl);
    state.pendingAvatarPreviewUrl = '';
  }
  $('#profile-avatar').value = '';
  $('#profile-avatar-file').value = '';
  renderProfileAvatarPreview('');
});

$('#profile-form').onsubmit = async e => {
  e.preventDefault();
  const btn = $('#profile-save-btn');
  const errBox = $('#profile-error');
  errBox.textContent = '';
  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    const username = $('#profile-username').value.trim();
    const displayName = $('#profile-display-name').value.trim();
    if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) {
      throw new Error('Username must be 3–24 letters, numbers, underscores, or hyphens.');
    }
    if (displayName.length < 2 || displayName.length > 48) {
      throw new Error('Display name must be 2–48 characters.');
    }
    let avatarUrl = $('#profile-avatar').value.trim();
    if (state.pendingAvatarFile) {
      btn.textContent = 'Uploading picture…';
      const uploaded = await uploadUserImage(state.pendingAvatarFile, 'avatars');
      avatarUrl = uploaded.url;
    }
    btn.textContent = 'Saving profile…';
    const d = await api('/api/me', {
      method: 'PATCH',
      body: JSON.stringify({
        username,
        displayName,
        bio: $('#profile-bio').value,
        avatar: avatarUrl,
        banner: $('#profile-banner').value.trim(),
        favoriteAnime: $('#profile-favorite-anime').value,
        favoriteManhwa: $('#profile-favorite-manhwa').value,
        profilePublic: $('#profile-public').checked,
        libraryPublic: $('#library-public').checked,
        showActivity: $('#activity-public').checked
      })
    });
    state.user = { ...state.user, ...d.user };
    state.pendingAvatarFile = null;
    if (state.pendingAvatarPreviewUrl) {
      URL.revokeObjectURL(state.pendingAvatarPreviewUrl);
      state.pendingAvatarPreviewUrl = '';
    }
    if (state.view === 'profile' && state.profileId === state.user.id) await loadPlatformView('profile', state);
    $('#profile-dialog').close();
    render();
    toast(d.warning || 'Profile saved');
  } catch (err) {
    errBox.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save profile';
  }
};

$('#signout').onclick = async () => {
  await api('/api/auth/signout', { method: 'POST' });
  state.entries = [];
  state.collections = [];
  state.authMode = 'signin';
  $('#profile-dialog').close();
  showAuth();
};

function exportData() {
  const data = { format: 'aurelis-archive', version: 1, exported_at: new Date().toISOString(), entries: state.entries, collections: state.collections };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = 'aurelis-archive-library.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

function exportCsv() {
  const fields = ['title', 'media', 'status', 'year', 'creator', 'publishers', 'release_status', 'rating', 'progress', 'total', 'genres', 'tags', 'favorite', 'reading_url', 'review', 'review_spoiler', 'notes', 'notes_spoiler'];
  const cell = value => {
    let text = Array.isArray(value) ? value.join('|') : String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const rows = [fields, ...state.entries.map(entry => fields.map(field => entry[field]))];
  const csv = rows.map(row => row.map(cell).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = 'aurelis-archive-library.csv';
  link.click();
  URL.revokeObjectURL(link.href);
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted && char === '"' && text[index + 1] === '"') { cell += '"'; index++; }
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === ',') { row.push(cell); cell = ''; }
    else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  if (quoted) throw new Error('This CSV has an unfinished quoted field.');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [headers, ...records] = rows;
  if (!headers?.length || !headers.includes('title')) throw new Error('The CSV needs a title column.');
  return records.filter(record => record.some(Boolean)).map(record => Object.fromEntries(headers.map((header, index) => [header.trim(), record[index] || ''])));
}

$('#export-csv').onclick = exportCsv;
$('#import-data').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const fileText = await f.text();
    const data = f.name.toLowerCase().endsWith('.csv')
      ? {
          entries: parseCsv(fileText).map(row => ({
            ...row,
            year: row.year ? Number(row.year) : null,
            rating: row.rating ? Number(row.rating) : null,
            progress: row.progress ? Number(row.progress) : 0,
            total: row.total ? Number(row.total) : null,
            genres: row.genres ? row.genres.split('|').map(item => item.trim()).filter(Boolean) : [],
            tags: row.tags ? row.tags.split('|').map(item => item.trim()).filter(Boolean) : [],
            favorite: row.favorite === true || row.favorite === 'true',
            review_spoiler: row.review_spoiler === true || row.review_spoiler === 'true',
            notes_spoiler: row.notes_spoiler === true || row.notes_spoiler === 'true'
          }))
        }
      : JSON.parse(fileText);
    if (!Array.isArray(data.entries)) throw new Error('This file does not contain an Aurelis Archive library.');
    let count = 0;
    for (const x of data.entries) {
      const copy = { ...x };
      delete copy.id;
      delete copy.user_id;
      delete copy.created_at;
      delete copy.updated_at;
      try {
        const { entry } = await api('/api/library', { method: 'POST', body: JSON.stringify(copy) });
        state.entries.push(entry);
        count++;
      } catch (err) {
        if (!err.message.includes('already in your library')) throw err;
      }
    }
    const cols = Array.isArray(data.collections) ? data.collections : [];
    for (const c of cols) {
      const created = await api('/api/collections', { method: 'POST', body: JSON.stringify({ name: c.name }) });
      const ids = (c.entry_ids || []).map(id => data.entries.find(x => x.id === id)).filter(Boolean).map(x => state.entries.find(y => y.title === x.title)?.id).filter(Boolean);
      if (ids.length) await api(`/api/collections/${created.id}`, { method: 'PATCH', body: JSON.stringify({ entry_ids: ids }) });
    }
    await load();
    toast(`Imported ${count} title${count === 1 ? '' : 's'}`);
  } catch (err) {
    toast(err.message);
  } finally {
    e.target.value = '';
  }
};

const titleDialog = $('#title-dialog');
let searchTimer;

function openAdd() {
  state.editId = null;
  state.pendingCoverFile = null;
  $('#modal-title').textContent = 'Add a title';
  $('#lookup-panel').classList.remove('hidden');
  $('#editor').classList.add('hidden');
  $('#search-results').innerHTML = '';
  $('#title-query').value = '';
  titleDialog.showModal();
  $('#title-query').focus();
}

function openEditor(entry) {
  state.editId = entry?.id || null;
  state.pendingCoverFile = null;
  $('#modal-title').textContent = entry ? 'Edit title' : 'Add manually';
  $('#lookup-panel').classList.toggle('hidden', Boolean(entry));
  $('#search-results').innerHTML = '';
  $('#editor').classList.remove('hidden');
  fillEditor(entry || { media: 'anime', status: 'planning', genres: [], tags: [], alt_titles: [], progress: 0 });
  titleDialog.showModal();
}

$('#manual-entry').onclick = () => openEditor(null);

async function runTitleLookup() {
  const q = $('#title-query').value.trim();
  const media = $('#title-query-media')?.value || 'all';
  if (q.length < 2) {
    $('#search-results').innerHTML = '';
    return;
  }
  $('#search-results').innerHTML = '<div class="search-loading"><span></span><span></span><span></span></div>';
  try {
    const d = await api(`/api/search?q=${encodeURIComponent(q)}&media=${encodeURIComponent(media)}`);
    $('#search-results').innerHTML = d.results.length
      ? d.results.map((x, i) => `<article class="search-result">
          ${x.cover ? `<img src="${esc(x.cover)}" alt="" loading="lazy">` : '<div class="search-cover-fallback">A</div>'}
          <div class="search-result-copy">
            <strong>${esc(x.title)}</strong>
            <small>${x.media === 'anime' ? 'Anime' : 'Manhwa'} · ${x.year || 'Year unknown'}${x.release_status ? ` · ${esc(releaseStatusLabel(x.release_status))}` : ''}${x.total ? ` · ${x.total} ${x.media === 'anime' ? 'eps' : 'ch.'}` : ''}</small>
            <small class="search-result-meta">${x.creator ? `${esc(x.creator)} · ` : ''}${(x.genres || []).slice(0, 3).map(esc).join(', ')} · <em>${esc(x.source_name || 'External')}</em></small>
          </div>
          <button class="btn btn-primary" type="button" data-pick="${i}">Select</button>
        </article>`).join('')
      : '<div class="empty"><strong>No matches found.</strong>Try another spelling or add the title manually.</div>';
    $('#search-results').dataset.results = JSON.stringify(d.results);
  } catch (err) {
    $('#search-results').innerHTML = `<div class="empty"><strong>Search is unavailable.</strong>${esc(err.message)} You can add the title manually.</div>`;
  }
}

$('#title-query').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runTitleLookup, 350);
});
$('#title-query-media')?.addEventListener('change', runTitleLookup);

$('#search-results').addEventListener('click', e => {
  const b = e.target.closest('[data-pick]');
  if (!b) return;
  const x = JSON.parse($('#search-results').dataset.results)[Number(b.dataset.pick)];
  fillEditor({ ...x, status: 'planning', progress: 0, genres: x.genres || [], tags: [], alt_titles: x.alt_titles || [] });
  $('#search-results').innerHTML = '';
  $('#editor').classList.remove('hidden');
  $('#modal-title').textContent = 'Review & register title';
});

function fillEditor(x) {
  const edit = Boolean(state.editId);
  const isExternal = Boolean(x.external_id);
  const lock = isExternal ? 'readonly aria-readonly="true"' : '';
  const media = x.media === 'manhwa' ? 'manhwa' : 'anime';
  const relStatus = releaseStatusLabel(x.release_status);

  const sourceBanner = isExternal
    ? `<div class="editor-source-banner editor-wide">
        <div>
          <strong>Source-managed metadata (${esc(x.source_name || 'External API')})</strong>
          <p>Official title details are locked to prevent accidental edits. Personal tracking, rating, review, notes, tags, and reading link are yours to edit.</p>
        </div>
        <div class="editor-source-actions">
          ${x.source_url ? `<a class="btn btn-subtle" href="${esc(x.source_url)}" target="_blank" rel="noopener noreferrer">View source ↗</a>` : ''}
          <button type="button" class="text-button" id="toggle-metadata-report">Report incorrect metadata</button>
        </div>
      </div>
      <div id="metadata-report-panel" class="metadata-report-box editor-wide hidden">
        <label>What is wrong?
          <select id="metadata-issue">
            <option value="Wrong chapter/episode count">Wrong chapter or episode count</option>
            <option value="Wrong title or cover">Wrong title or cover image</option>
            <option value="Wrong author/studio/publisher">Wrong author, studio, or publisher</option>
            <option value="Wrong format or status">Wrong format (anime vs manhwa) or release status</option>
            <option value="Other metadata error">Other metadata error</option>
          </select>
        </label>
        <label>Correction details<textarea id="metadata-issue-details" rows="2" maxlength="1000" placeholder="Share the correct details or source link…"></textarea></label>
        <button type="button" class="btn btn-subtle" id="submit-metadata-report">Submit metadata report</button>
      </div>`
    : `<div class="editor-source-banner editor-wide manual">
        <div>
          <strong>Manual entry</strong>
          <p>You control all metadata for this custom title, including cover upload, genres, creator, and totals.</p>
        </div>
      </div>`;

  $('#editor').innerHTML = `<form id="title-form" class="editor-sections">
    ${sourceBanner}
    <fieldset class="editor-group">
      <legend>Official Metadata</legend>
      <div class="editor-grid">
        <label>Title<input name="title" required value="${esc(x.title || '')}" ${lock}></label>
        <label>Format
          ${isExternal
            ? `<input type="hidden" name="media" value="${media}"><input value="${media === 'anime' ? 'Anime' : 'Manhwa'}" readonly aria-readonly="true">`
            : `<select name="media" id="editor-media-select"><option value="anime" ${media === 'anime' ? 'selected' : ''}>Anime</option><option value="manhwa" ${media === 'manhwa' ? 'selected' : ''}>Manhwa</option></select>`}
        </label>
        <label>Author, artist, or studio<input name="creator" value="${esc(x.creator || '')}" ${lock}></label>
        <label>Publishers / Magazine<input name="publishers" value="${esc(x.publishers || '')}" ${lock}></label>
        <label>Release year<input name="year" type="number" min="1800" max="2200" value="${x.year || ''}" ${lock}></label>
        <label>Release status
          ${isExternal
            ? `<input type="hidden" name="release_status" value="${esc(x.release_status || '')}"><input value="${esc(relStatus || 'Unknown')}" readonly aria-readonly="true">`
            : `<select name="release_status"><option value="" ${!x.release_status ? 'selected' : ''}>Unknown</option><option value="RELEASING" ${x.release_status === 'RELEASING' ? 'selected' : ''}>Ongoing</option><option value="FINISHED" ${x.release_status === 'FINISHED' ? 'selected' : ''}>Finished</option><option value="HIATUS" ${x.release_status === 'HIATUS' ? 'selected' : ''}>On hiatus</option><option value="NOT_YET_RELEASED" ${x.release_status === 'NOT_YET_RELEASED' ? 'selected' : ''}>Upcoming</option></select>`}
        </label>
        <label>Total <span id="editor-total-unit">${media === 'anime' ? 'episodes' : 'chapters'}</span><input name="total" type="number" min="0" value="${x.total ?? ''}" placeholder="Unknown" ${lock}></label>
        <label>Genres<input name="genres" value="${esc((x.genres || []).join(', '))}" placeholder="Action, Fantasy, Romance" ${lock}></label>
        <label class="editor-wide">Alternative titles<input name="alt_titles" value="${esc((x.alt_titles || []).join(', '))}" ${lock}></label>
        <label class="editor-wide">Cover image URL<input name="cover" id="editor-cover-url" value="${esc(x.cover || '')}" placeholder="https://…" ${lock}></label>
        ${!isExternal ? `<div class="editor-wide cover-upload-row"><label class="btn btn-subtle file-label">Upload custom cover<input id="editor-cover-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label><span id="editor-cover-file-note" class="row-sub">Or paste an image URL above.</span></div>` : ''}
        <label class="editor-wide">Description<textarea name="description" rows="3" ${lock}>${esc(x.description || '')}</textarea></label>
      </div>
    </fieldset>

    <fieldset class="editor-group">
      <legend>Your Progress &amp; Tracking</legend>
      <div class="editor-grid">
        <label>Status<select name="status" id="editor-status-select">${Object.entries(statusNames).map(([k, v]) => `<option value="${k}" ${x.status === k ? 'selected' : ''}>${k === 'planning' ? planLabel(media) : v}</option>`).join('')}</select></label>
        <label>Your rating / 10<input name="rating" type="number" min="0" max="10" step="0.1" value="${x.rating ?? ''}" placeholder="Not rated"></label>
        <label><span id="editor-progress-unit">${media === 'anime' ? 'Episodes watched' : 'Chapters read'}</span><input name="progress" type="number" min="0" ${x.total != null ? `max="${x.total}"` : ''} value="${x.progress || 0}"></label>
        <label>Custom tags<input name="tags" value="${esc((x.tags || []).join(', '))}" placeholder="comfort read, top ten"></label>
        <label>Started<input name="started" type="date" value="${esc(x.started || '')}"></label>
        <label>Completed<input name="completed" type="date" value="${esc(x.completed || '')}"></label>
        <label id="editor-reading-url-wrap" class="editor-wide ${media === 'manhwa' ? '' : 'hidden'}">Where you read it<input name="reading_url" type="url" value="${esc(x.reading_url || '')}" placeholder="https://…"></label>
      </div>
    </fieldset>

    <fieldset class="editor-group">
      <legend>Personal Notes &amp; Review</legend>
      <div class="editor-grid">
        <label class="editor-wide">Personal notes<textarea name="notes" rows="2" placeholder="What do you want to remember?">${esc(x.notes || '')}</textarea></label>
        <div class="checks editor-wide"><label><input name="notes_spoiler" type="checkbox" ${x.notes_spoiler ? 'checked' : ''}> Notes contain spoilers</label><label><input name="favorite" type="checkbox" ${x.favorite ? 'checked' : ''}> Favorite</label></div>
        <label class="editor-wide">Your review<textarea name="review" rows="3" placeholder="Your thoughts, in your own words…">${esc(x.review || '')}</textarea></label>
        <div class="checks editor-wide"><label><input name="review_spoiler" type="checkbox" ${x.review_spoiler ? 'checked' : ''}> Review contains spoilers</label></div>
      </div>
    </fieldset>

    <input type="hidden" name="external_id" value="${esc(x.external_id || '')}">
    <input type="hidden" name="source_name" value="${esc(x.source_name || '')}">
    <input type="hidden" name="source_url" value="${esc(x.source_url || '')}">
    <p id="editor-error" class="form-error" role="alert"></p>
    <div class="editor-actions">
      <button type="button" class="btn btn-subtle" id="editor-cancel">Cancel</button>
      <button type="submit" id="editor-submit" class="btn btn-primary">${edit ? 'Save changes' : 'Add to library'}</button>
    </div>
  </form>`;

  $('#editor-media-select')?.addEventListener('change', ev => {
    const nextMedia = ev.target.value === 'manhwa' ? 'manhwa' : 'anime';
    $('#editor-total-unit').textContent = nextMedia === 'anime' ? 'episodes' : 'chapters';
    $('#editor-progress-unit').textContent = nextMedia === 'anime' ? 'Episodes watched' : 'Chapters read';
    $('#editor-reading-url-wrap')?.classList.toggle('hidden', nextMedia !== 'manhwa');
    const planOpt = $('#editor-status-select option[value="planning"]');
    if (planOpt) planOpt.textContent = planLabel(nextMedia);
  });

  $('#editor-cover-file')?.addEventListener('change', ev => {
    const file = ev.target.files?.[0];
    if (!file) return;
    state.pendingCoverFile = file;
    $('#editor-cover-file-note').textContent = `Selected: ${file.name} (uploads on save)`;
  });

  $('#toggle-metadata-report')?.addEventListener('click', () => {
    $('#metadata-report-panel')?.classList.toggle('hidden');
  });

  $('#submit-metadata-report')?.addEventListener('click', async () => {
    const issue = $('#metadata-issue')?.value || 'Metadata error';
    const details = $('#metadata-issue-details')?.value || '';
    try {
      await api('/api/metadata-report', {
        method: 'POST',
        body: JSON.stringify({
          external_id: x.external_id,
          source_name: x.source_name,
          title: x.title,
          media: x.media,
          issue,
          details
        })
      });
      $('#metadata-report-panel')?.classList.add('hidden');
      toast('Metadata correction report submitted');
    } catch (err) { toast(err.message); }
  });

  $('#editor-cancel').onclick = () => {
    if (edit) titleDialog.close();
    else $('#editor').classList.add('hidden');
  };

  $('#title-form').onsubmit = async ev => {
    ev.preventDefault();
    const errBox = $('#editor-error');
    const submitBtn = $('#editor-submit');
    errBox.textContent = '';
    submitBtn.disabled = true;
    try {
      const fd = new FormData(ev.target);
      const o = Object.fromEntries(fd.entries());
      for (const k of ['genres', 'tags', 'alt_titles']) o[k] = o[k] ? o[k].split(',').map(t => t.trim()).filter(Boolean) : [];
      for (const k of ['notes_spoiler', 'review_spoiler', 'favorite']) o[k] = fd.has(k);
      for (const k of ['rating', 'progress', 'total', 'year']) o[k] = o[k] === '' ? null : Number(o[k]);
      validateEntryUpdate({}, o);
      if (state.pendingCoverFile && !isExternal) {
        submitBtn.textContent = 'Uploading cover…';
        const uploaded = await uploadUserImage(state.pendingCoverFile, 'covers');
        o.cover = uploaded.url;
      }
      submitBtn.textContent = 'Saving…';
      if (state.editId) {
        const { entry } = await api(`/api/library/${state.editId}`, { method: 'PATCH', body: JSON.stringify(o) });
        state.entries = state.entries.map(e => String(e.id) === String(entry.id) ? entry : e);
        state.detail = entry;
      } else {
        const { entry } = await api('/api/library', { method: 'POST', body: JSON.stringify(o) });
        state.entries.unshift(entry);
      }
      state.pendingCoverFile = null;
      titleDialog.close();
      state.view = state.editId ? 'detail' : 'library';
      render();
      toast(state.editId ? 'Changes saved' : 'Added to your library');
    } catch (err) {
      errBox.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = edit ? 'Save changes' : 'Add to library';
    }
  };
}

$('#profile-dialog').addEventListener('click', e => {
  if (e.target === e.currentTarget) e.currentTarget.close();
});

document.addEventListener('keydown', e => {
  if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
    openAdd();
  }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
    e.preventDefault();
    $('#global-search').focus();
  }
  if (e.key === 'Escape' && titleDialog.open) titleDialog.close();
});

function libraryView() {
  const entries = filtered();
  const isPlanning = state.view === 'planning';
  const showStatusFilter = !['current', 'completed', 'planning'].includes(state.view);
  const showMediaFilter = !['anime', 'manhwa'].includes(state.view);
  const title = {
    library: 'My library',
    anime: 'Anime collection',
    manhwa: 'Manhwa collection',
    current: 'In progress',
    completed: 'Completed stories',
    planning: planLabel(state.filterMedia === 'all' ? null : state.filterMedia),
    favorites: 'Your favorites'
  }[state.view] || 'My library';

  const summary = isPlanning
    ? `${entries.length} ${entries.length === 1 ? 'title' : 'titles'} saved to watch or read later. Move a title to In progress whenever you start.`
    : `${entries.length} ${entries.length === 1 ? 'title' : 'titles'} in this view${state.query ? ` for “${esc(state.query)}”` : ''}. Every rating, note, and next chapter belongs to you.`;

  const lead = entries[0], side = entries.slice(1, 3), tags = [...new Set(entries.flatMap(e => (e.genres || []).concat(e.tags || [])))].sort();

  return `<section class="library-masthead">
    <div class="library-intro">
      <p class="eyebrow">${state.view === 'anime' ? 'THE ANIME SHELF' : state.view === 'manhwa' ? 'THE MANHWA SHELF' : state.view === 'favorites' ? 'KEPT CLOSE' : isPlanning ? 'UP NEXT ON YOUR SHELF' : 'YOUR PERSONAL COLLECTION'}</p>
      <h1>${title}</h1>
      <p class="library-summary">${summary}</p>
      <div class="library-metrics"><span><b>${state.entries.filter(e => e.status === 'current').length}</b> in progress</span><i></i><span><b>${state.entries.filter(e => e.status === 'completed').length}</b> completed</span></div>
      <button class="btn btn-primary" id="library-add">＋ Add a title</button>
    </div>
    <div class="library-artboard">
      ${lead?.cover ? `<img class="library-feature-cover" src="${esc(lead.cover)}" alt="Cover for ${esc(lead.title)}" data-detail="${esc(lead.id)}" width="360" height="510">` : lead ? `<div class="library-feature-cover cover-placeholder" data-detail="${esc(lead.id)}">${esc(lead.title)}</div>` : `<div class="art-orbit" aria-hidden="true"><i></i><span>✦</span></div>`}
      ${side.map((e, i) => e.cover ? `<img class="library-side-cover side-${i + 1}" src="${esc(e.cover)}" alt="Cover for ${esc(e.title)}" data-detail="${esc(e.id)}" loading="lazy" width="280" height="400">` : `<div class="library-side-cover side-${i + 1} cover-placeholder" data-detail="${esc(e.id)}">${esc(e.title)}</div>`).join('')}
      <div class="art-caption"><span>${lead ? esc(lead.media === 'anime' ? 'FEATURED ANIME' : 'FEATURED MANHWA') : 'A SHELF FOR YOUR STORIES'}</span><strong>${lead ? esc(lead.title) : 'Your collection begins here'}</strong>${lead?.rating != null ? `<small>★ ${Number(lead.rating).toFixed(1)} / 10</small>` : ''}</div>
      <div class="art-glow"></div>
    </div>
  </section>
  <section class="library-controls">
    <div class="library-toolbar">
      <label class="filter-search"><span aria-hidden="true">⌕</span><input id="library-search" value="${esc(state.query)}" aria-label="Search titles, notes, and reviews" placeholder="Search titles, notes, reviews"></label>
      ${showStatusFilter ? `<select id="filter-status" class="select-control" aria-label="Filter by status"><option value="all">All statuses</option>${Object.entries(statusNames).map(([k, v]) => `<option value="${k}" ${state.filterStatus === k ? 'selected' : ''}>${v}</option>`).join('')}</select>` : ''}
      ${showMediaFilter ? `<select id="filter-media" class="select-control" aria-label="Filter by format"><option value="all">All formats</option><option value="anime" ${state.filterMedia === 'anime' ? 'selected' : ''}>Anime</option><option value="manhwa" ${state.filterMedia === 'manhwa' ? 'selected' : ''}>Manhwa</option></select>` : ''}
      <select id="sort-order" class="select-control" aria-label="Sort titles">
        <option value="updated" ${state.sort === 'updated' ? 'selected' : ''}>Recently updated</option>
        <option value="added" ${state.sort === 'added' ? 'selected' : ''}>Recently added</option>
        <option value="alphabet" ${state.sort === 'alphabet' ? 'selected' : ''}>Title A–Z</option>
        <option value="reverse" ${state.sort === 'reverse' ? 'selected' : ''}>Title Z–A</option>
        <option value="high" ${state.sort === 'high' ? 'selected' : ''}>Highest rated</option>
        <option value="low" ${state.sort === 'low' ? 'selected' : ''}>Lowest rated</option>
        <option value="progress" ${state.sort === 'progress' ? 'selected' : ''}>Most progress</option>
        <option value="completed" ${state.sort === 'completed' ? 'selected' : ''}>Recently completed</option>
      </select>
    </div>
    ${tags.length ? `<div class="genre-filter"><span>Explore by</span><button class="filter-chip ${!state.filterTag ? 'active' : ''}" data-tag="">Everything</button>${tags.map(t => `<button class="filter-chip ${state.filterTag === t ? 'active' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
  </section>
  <section class="library-results">
    <div class="results-heading">
      <div><p class="eyebrow">THE COLLECTION</p><h2>${state.filterTag ? esc(state.filterTag) : state.query ? 'Search results' : 'All titles'} <span>${entries.length}</span></h2></div>
      <p>Sorted by ${({ updated: 'recently updated', added: 'recently added', alphabet: 'title A–Z', reverse: 'title Z–A', high: 'highest rating', low: 'lowest rating', progress: 'most progress', completed: 'recently completed' })[state.sort]}</p>
    </div>
    ${entries.length ? `<div class="card-grid">${entries.map(e => card(e)).join('')}</div>` : `<div class="library-empty"><img class="mascot-inline" src="./mascots/${state.view === 'completed' ? 'happy' : 'sleepy'}.png" alt=""><h3>${state.query || state.filterTag ? 'Nothing matches this view yet.' : 'This shelf is waiting for a story.'}</h3><p>${state.query || state.filterTag ? 'Try another title, tag, or filter.' : 'Search a title or add one manually to start your collection.'}</p><button class="btn btn-subtle" id="library-add">Add a title</button></div>`}
  </section>`;
}

function render() {
  if (!state.user) return;
  $('#app-loading').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#auth-screen').classList.add('hidden');
  $('#profile-name').textContent = state.user.displayName || state.user.username;
  $('#profile-handle').textContent = `@${state.user.username}`;

  const av = state.user.avatar;
  const initial = (state.user.displayName || state.user.username || 'M')[0].toUpperCase();
  $('#avatar-mini').innerHTML = av ? `<img src="${esc(av)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover">` : initial;
  $('#settings-open-top').innerHTML = av ? `<img src="${esc(av)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover">` : initial;
  $('#library-count').textContent = state.entries.length;

  const unreadNotifications = state.notifications.filter(item => !item.read).length;
  $('#notification-count').textContent = unreadNotifications;
  $('#notification-count').classList.toggle('hidden', unreadNotifications === 0);
  updateMessagesUnreadBadge(state);

  const labels = {
    dashboard: 'Overview',
    library: 'My library',
    anime: 'Anime',
    manhwa: 'Manhwa',
    current: 'In progress',
    completed: 'Completed',
    planning: planLabel(state.filterMedia === 'all' ? null : state.filterMedia),
    surprise: 'Surprise me',
    favorites: 'Favorites',
    collections: 'Collections',
    statistics: 'Statistics',
    community: 'Community',
    messages: 'Messages',
    discover: 'Discover',
    notifications: 'Notifications',
    profile: 'My profile',
    admin: 'Admin center',
    detail: state.detail?.title || 'Title'
  };

  $('#view-label').textContent = labels[state.view] || 'Collections';
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === state.view));
  $('#navigation [data-random]')?.classList.toggle('active', state.view === 'surprise');
  $('#global-search').value = state.query;
  $('#admin-nav').classList.toggle('hidden', !state.user.admin && String(state.user.email || '').toLowerCase() !== 'aravraina09@gmail.com');

  const isPlatform = ['community', 'messages', 'discover', 'profile', 'notifications', 'admin'].includes(state.view);
  const out = isPlatform
    ? platformView(state)
    : state.view === 'dashboard'
      ? dashboard()
      : state.view === 'statistics'
        ? statistics()
        : state.view === 'surprise'
          ? surpriseView()
          : state.view === 'collections'
            ? (state.collection ? collectionDetail(state.collection) : collectionsView())
            : state.view === 'detail'
              ? detailView(state.detail)
              : libraryView();

  const content = $('#content');
  content.classList.remove('page-enter');
  content.innerHTML = out;
  if (state.view === 'detail' && state.detail?.media === 'manhwa' && state.detail.reading_url) {
    try {
      const readingUrl = new URL(state.detail.reading_url);
      if (['http:', 'https:'].includes(readingUrl.protocol)) {
        const link = document.createElement('a');
        link.className = 'btn btn-glass';
        link.href = readingUrl.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Open reading site ↗';
        content.querySelector('.detail-actions')?.append(link);
      }
    } catch { /* Malformed legacy URLs are omitted from detail actions. */ }
  }
  void content.offsetWidth;
  content.classList.add('page-enter');

  if (state.view === 'dashboard') {
    const favorites = sorted(state.entries.filter(e => e.favorite)).slice(0, 5);
    if (favorites.length) {
      content.insertAdjacentHTML('beforeend', `<section class="shelf-section favorite-shelf"><div class="section-row"><div><h2>Saved favorites</h2><p>The titles you want to keep close.</p></div><button class="quiet-link" data-view-link="favorites">See all <span aria-hidden="true">↗</span></button></div><div class="shelf-track">${favorites.map(e => card(e)).join('')}</div></section>`);
    }
  }
  syncRoute();
}
