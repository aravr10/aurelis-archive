import { api, firebaseReady, firebaseSetupError, resetPassword, signInWithGoogle, usingLocalBackend, waitForAuth } from './backend.js';
import { handlePlatformChange, handlePlatformClick, handlePlatformSubmit, loadPlatformView, platformView } from './platform.js?v=1b966a6';

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const state = { user: null, entries: [], collections: [], platform: {}, notifications: [], view: 'dashboard', query: '', sort: 'updated', filterStatus: 'all', filterMedia: 'all', filterTag: '', detail: null, editId: null, authMode: 'signin', surpriseMedia: 'all', surpriseGenre: 'all', surpriseMinimum: 0, surpriseSeen: [] };
const statusNames = { planning: 'Plan to Watch / Read', current: 'In progress', completed: 'Completed', hold: 'On hold', dropped: 'Dropped' };
const planLabel = media => media === 'anime' ? 'Plan to Watch' : media === 'manhwa' ? 'Plan to Read' : 'Plan to Watch / Read';
const statusLabel = (status, media) => status === 'planning' ? planLabel(media) : statusNames[status] || 'In progress';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const save = (id, data) => {
  const current = state.entries.find(entry => String(entry.id) === String(id));
  const next = { ...current, ...data };
  if (next.progress < 0 || (next.total != null && next.total < 0)) throw new Error('Progress and totals must be zero or higher.');
  if (next.total != null && next.progress > next.total) {
    throw new Error(`${next.media === 'manhwa' ? 'Read chapters' : 'Watched episodes'} cannot exceed the known total (${next.total}).`);
  }
  return api(`/api/library/${id}`, { method: 'PATCH', body: JSON.stringify(data) }).then(({ entry }) => {
  const i = state.entries.findIndex(e => e.id === id);
  if (i >= 0) state.entries[i] = entry;
  if (state.detail?.id === id) state.detail = entry;
  render();
    return entry;
  });
};
function toast(s) {
  const t = $('#toast');
  t.textContent = s;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2400)
}
function img(e, cls = 'mini-cover') {
  return e.cover ? `<img class="${cls}" src="${esc(e.cover)}" alt="" loading="lazy" onerror="this.style.display='none'">` : `<div class="${cls} cover-placeholder">${esc(e.title)}</div>`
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
    avg: avg.length ? (avg.reduce((sum, item) => sum + item.rating, 0) / avg.length).toFixed(1) : '—'
  };
}
function sorted(list) {
  return [...list].sort((a, b) => {
    switch (state.sort) { case 'alphabet': return a.title.localeCompare(b.title); case 'reverse': return b.title.localeCompare(a.title); case 'high': return (b.rating ?? -1) - (a.rating ?? -1); case 'low': return (a.rating ?? 99) - (b.rating ?? 99); case 'added': return b.id - a.id; case 'progress': return b.progress - a.progress; case 'completed': return (b.completed || '').localeCompare(a.completed || ''); default: return b.updated_at.localeCompare(a.updated_at) }
  })
}
function filtered() {
  let e = state.entries.filter(x => {
    const q = state.query.toLowerCase();
    const hay = [x.title, ...(x.alt_titles || []), x.notes, x.review].join(' ').toLowerCase();
    if (q && !hay.includes(q)) return false;
    if (state.filterStatus !== 'all' && x.status !== state.filterStatus) return false;
    if (state.filterMedia !== 'all' && x.media !== state.filterMedia) return false;
    if (state.filterTag && !(x.genres || []).concat(x.tags || []).includes(state.filterTag)) return false;
    switch (state.view) { case 'anime': if (x.media !== 'anime') return false; break; case 'manhwa': if (x.media !== 'manhwa') return false; break; case 'current': if (x.status !== 'current') return false; break; case 'completed': if (x.status !== 'completed') return false; break; case 'planning': if (x.status !== 'planning') return false; break; case 'favorites': if (!x.favorite) return false; break; }
    return true
  });
  return sorted(e)
}
function heading(title, subtitle, action = '') {
  return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div>${action}</div>`
}
function row(e, withQuick = false) {
  const progressLabel = e.total ? `${e.progress || 0} / ${e.total}` : `${e.progress || 0} ${e.media === 'anime' ? 'eps' : 'ch.'}`;
  return `<div class="title-row">${img(e)}<div><div class="row-name" data-detail="${e.id}">${esc(e.title)}</div><div class="row-sub">${statusLabel(e.status, e.media)} · ${progressLabel}</div>${withQuick && e.status === 'current' ? `<div class="progress-quick"><button data-progress="${e.id}" data-delta="-1" aria-label="Decrease progress">−</button><span>${progressLabel}</span><button data-progress="${e.id}" data-delta="1" aria-label="Increase progress">+</button></div>` : ''}</div><div class="row-right">${e.rating != null ? `<strong>${Number(e.rating).toFixed(1)}</strong><small>your rating</small>` : `<small>${e.media === 'anime' ? 'Anime' : 'Manhwa'}</small>`}</div></div>`
}
function statistics() {
  const e = state.entries, s = stats(), counts = Array.from({ length: 10 }, (_, i) => e.filter(x => Math.round(x.rating || 0) === i + 1).length), max = Math.max(1, ...counts);
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date();
    d.setMonth(d.getMonth() - 5 + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return { key, label: d.toLocaleDateString(undefined, { month: 'short' }), n: e.filter(x => x.completed?.startsWith(key)).length }
  }), mmax = Math.max(1, ...months.map(x => x.n));
  const animePct = s.animeCompletionPercent, manhwaPct = s.manhwaCompletionPercent;
  return `${heading('Your story so far', 'A quiet look at what you have been watching, reading, and rating.')}<div class="stats-grid"><div class="stat-card"><span class="stat-icon">◷</span><div><div class="stat-value">${s.current}</div><div class="stat-name">In progress</div></div></div><div class="stat-card"><span class="stat-icon">✓</span><div><div class="stat-value">${s.completed}</div><div class="stat-name">Completed across both formats</div></div></div><div class="stat-card"><span class="stat-icon">⌑</span><div><div class="stat-value">${s.planning}</div><div class="stat-name">Planned to watch or read</div></div></div><div class="stat-card"><span class="stat-icon">★</span><div><div class="stat-value">${s.avg}</div><div class="stat-name">Average rating</div></div></div></div><div class="stats-grid media-stats"><section class="detail-box"><p class="eyebrow">ANIME</p><h2>${s.animeCompleted} <small>/ ${s.anime} completed</small></h2><p>${s.episodes} episodes watched · ${animePct}% of your anime titles completed</p><div class="card-progress"><span style="width:${animePct}%"></span></div></section><section class="detail-box"><p class="eyebrow">MANHWA</p><h2>${s.manhwaCompleted} <small>/ ${s.manhwa} completed</small></h2><p>${s.chapters} chapters read · ${manhwaPct}% of your manhwa titles completed</p><div class="card-progress"><span style="width:${manhwaPct}%"></span></div></section><section class="detail-box"><p class="eyebrow">COMBINED LIBRARY</p><h2>${s.completed} <small>/ ${s.total} completed</small></h2><p>${s.completedPercent}% of all saved titles completed. Episodes and chapters remain separate totals.</p><div class="card-progress"><span style="width:${s.completedPercent}%"></span></div></section></div><div class="detail-grid"><section class="detail-box"><h3>Titles completed by month</h3><div class="chart">${months.map(x => `<div class="bar-wrap"><div class="bar" style="height:${x.n / mmax * 85}%"></div>${x.label}<b>${x.n}</b></div>`).join('')}</div></section><section class="detail-box"><h3>Your rating spread</h3><div class="rating-bars">${counts.map((n, i) => `<div class="rating-bar"><i style="height:${n / max * 95}px"></i>${i + 1}</div>`).join('')}</div></section><section class="detail-box"><h3>Watching & reading activity</h3><p>${s.episodes} anime episodes watched<br>${s.chapters} manhwa chapters read<br>${s.anime} anime titles · ${s.manhwa} manhwa titles</p></section><section class="detail-box"><h3>Most common genres</h3><p>${Object.entries(e.flatMap(x => x.genres || []).reduce((a, g) => {
    a[g] = (a[g] || 0) + 1;
    return a
  }, {})).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([g, n]) => `${esc(g)} (${n})`).join(' · ') || 'Add some titles to see your genre mix.'}</p></section></div>`
}
function collectionsView() {
  return `${heading('Collections', 'Gather titles into your own little shelves.', `<button class="btn btn-primary" id="new-collection">＋ New collection</button>`)}${state.collections.length ? `<div class="collection-list">${state.collections.map(c => `<div class="collection-card"><h3>${esc(c.name)}</h3><p>${c.entry_ids.length} ${c.entry_ids.length === 1 ? 'title' : 'titles'}</p><div class="collection-actions"><button class="btn btn-subtle" data-open-collection="${c.id}">View titles</button><button class="text-button danger" data-delete-collection="${c.id}">Delete</button></div></div>`).join('')}</div>` : `<div class="empty"><strong>Your shelves, your way.</strong>Create a collection for favorites, comfort reads, or your next top ten.</div>`}`
}
function collectionDetail(c) {
  const entries = c.entry_ids.map(id => state.entries.find(e => e.id === id)).filter(Boolean);
  const available = state.entries.filter(e => !c.entry_ids.map(String).includes(String(e.id)));
  return `${heading(c.name, `${entries.length} titles in this collection.`, `<button class="btn btn-subtle" data-view-link="collections">← Collections</button>`)}<div class="library-toolbar"><label class="filter-search collection-picker"><span aria-hidden="true">＋</span><input id="collection-title-search" list="collection-title-options" placeholder="Search your library to add a title…" aria-label="Search titles to add to this collection"><datalist id="collection-title-options">${available.map(e => `<option value="${esc(e.title)}" data-entry-id="${esc(e.id)}"></option>`).join('')}</datalist></label><button class="btn btn-subtle" id="new-collection">＋ New collection</button></div>${entries.length ? `<div class="card-grid">${entries.map(card).join('')}</div>` : `<div class="empty"><strong>This collection is ready.</strong>Search your library above to add a title.</div>`}`
}
function surpriseView() {
  const genres = [...new Set(state.entries.filter(e => e.status === 'planning').flatMap(e => e.genres || []))].sort();
  const candidates = state.entries.filter(e => e.status === 'planning' && (state.surpriseMedia === 'all' || e.media === state.surpriseMedia) && (state.surpriseGenre === 'all' || (e.genres || []).includes(state.surpriseGenre)) && (e.rating == null || e.rating >= Number(state.surpriseMinimum)));
  const picked = candidates.find(e => String(e.id) === String(state.surprisePick));
  return `${heading('Surprise me', 'A little nudge toward something already waiting on your shelf.')}<section class="detail-box surprise-controls"><label>Format<select id="surprise-media"><option value="all" ${state.surpriseMedia === 'all' ? 'selected' : ''}>Anime or manhwa</option><option value="anime" ${state.surpriseMedia === 'anime' ? 'selected' : ''}>Anime</option><option value="manhwa" ${state.surpriseMedia === 'manhwa' ? 'selected' : ''}>Manhwa</option></select></label><label>Genre<select id="surprise-genre"><option value="all">Any genre</option>${genres.map(g => `<option value="${esc(g)}" ${state.surpriseGenre === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label><label>Minimum personal rating<select id="surprise-minimum"><option value="0">Any rating</option>${[5,6,7,8,9].map(n => `<option value="${n}" ${Number(state.surpriseMinimum) === n ? 'selected' : ''}>${n} / 10</option>`).join('')}</select></label><button class="btn btn-primary" data-random>✦ Pick another</button></section>${picked ? `<section class="surprise-result">${picked.cover ? `<img src="${esc(picked.cover)}" alt="Cover for ${esc(picked.title)}">` : '<div class="public-title-placeholder">✦</div>'}<div><p class="eyebrow">FROM YOUR PLAN TO ${picked.media === 'anime' ? 'WATCH' : 'READ'}</p><h2>${esc(picked.title)}</h2><p>${esc(picked.description || 'A story you saved for later.')}</p><p>${(picked.genres || []).map(g => `<span class="detail-tag">${esc(g)}</span>`).join(' ')} ${picked.rating != null ? `· ★ ${Number(picked.rating).toFixed(1)}` : ''}</p><button class="btn btn-subtle" data-detail="${picked.id}">Open title & update status</button></div></section>` : `<div class="library-empty"><div class="empty-mark">✦</div><h3>${candidates.length ? 'Pick another title to reveal a match.' : 'Nothing fits those filters yet.'}</h3><p>${candidates.length ? `${candidates.length} planned titles are eligible.` : 'Try another format or genre, or add titles to your plan.'}</p><button class="btn btn-primary" data-view-link="planning">Browse your plan</button></div>`}`;
}
// Artwork-led, shared card and detail patterns keep every library view cohesive.
function card(e) {
  const pct = e.total ? Math.min(100, 100 * e.progress / e.total) : 0;
  return `<article class="title-card"><div class="cover-wrap">${e.cover ? `<img class="cover-art" src="${esc(e.cover)}" alt="Cover for ${esc(e.title)}" loading="lazy" width="360" height="510" data-detail="${e.id}">` : `<div class="cover-placeholder" data-detail="${e.id}">${esc(e.title)}</div>`}<div class="cover-vignette"></div><div class="cover-badges">${e.rating != null ? `<span class="card-rating">★ ${Number(e.rating).toFixed(1)}</span>` : `<span class="format-pill">${e.media === 'anime' ? 'Anime' : 'Manhwa'}</span>`}<button class="card-heart ${e.favorite ? 'on' : ''}" data-favorite="${e.id}" aria-label="${e.favorite ? 'Remove from' : 'Add to'} favorites">${e.favorite ? '♥' : '♡'}</button></div><div class="cover-actions"><button data-edit="${e.id}" aria-label="Edit ${esc(e.title)}">Edit title</button>${e.status === 'current' ? `<button data-progress="${e.id}" data-delta="1">+ ${e.media === 'anime' ? 'Episode' : 'Chapter'}</button>` : ''}</div>${(e.genres || []).slice(0, 2).length ? `<div class="cover-tags">${(e.genres || []).slice(0, 2).map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}</div><div class="card-info"><div class="card-title" data-detail="${e.id}">${esc(e.title)}</div><div class="card-meta"><span>${statusLabel(e.status, e.media)}</span>${e.rating != null ? `<span class="card-rating-text">${Number(e.rating).toFixed(1)} / 10</span>` : ''}</div>${e.status === 'current' ? `<div class="card-progress"><span style="width:${pct}%"></span></div><div class="card-meta"><span>${e.progress || 0} ${e.media === 'anime' ? 'episodes' : 'chapters'}</span><span>${e.total || '?'}</span></div>` : ''}</div></article>`
}
function dashboard() {
  const s = stats(), name = esc(state.user?.username || 'there'), hour = new Date().getHours(), greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening', current = sorted(state.entries.filter(e => e.status === 'current')).slice(0, 5), recent = [...state.entries].sort((a, b) => b.id - a.id).slice(0, 6), completed = sorted(state.entries.filter(e => e.status === 'completed')).slice(0, 5), featured = current[0] || state.entries.find(e => e.favorite) || sorted(state.entries)[0], plans = state.entries.some(e => e.status === 'planning');
  const shelf = (title, list, view, sub = '') => `<section class="shelf-section"><div class="section-row"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div><button class="quiet-link" data-view-link="${view}">See all <span aria-hidden="true">↗</span></button></div>${list.length ? `<div class="shelf-track">${list.map(card).join('')}</div>` : `<div class="shelf-empty"><span class="shelf-empty-icon">✦</span><div><strong>A little room for a new favorite.</strong><p>Add a title and it will find a home here.</p></div><button class="btn btn-subtle" id="library-add">Add a title</button></div>`}</section>`;
  return `<section class="welcome-row"><div><p class="eyebrow">YOUR STORY ARCHIVE</p><h1>${greeting}, ${name}.</h1><p>Your next chapter is right where you left it.</p></div><div class="welcome-actions">${plans ? '<button class="btn btn-glass" data-random><span>✦</span> Surprise me</button>' : ''}<button class="btn btn-primary" id="add-open">＋ Add a title</button></div></section>${featured ? `<section class="feature-banner">${featured.cover ? `<img class="feature-image" src="${esc(featured.cover)}" alt="" width="960" height="540">` : ''}<div class="feature-veil"></div><div class="feature-copy"><span class="feature-kicker"><i></i>${featured.status === 'current' ? 'CONTINUE YOUR STORY' : featured.favorite ? 'A FAVORITE FROM YOUR LIBRARY' : 'RECENTLY ADDED TO YOUR LIBRARY'}</span><h2>${esc(featured.title)}</h2><p>${esc(featured.description || 'A story in your collection, ready whenever you are.')}</p><div class="feature-meta">${featured.rating != null ? `<span class="feature-rating">★ ${Number(featured.rating).toFixed(1)}</span>` : ''}${featured.media === 'anime' ? 'Anime' : 'Manhwa'}${featured.year ? `<span>${featured.year}</span>` : ''}</div><div class="feature-actions"><button class="btn btn-primary" data-detail="${featured.id}">View title</button>${featured.status === 'current' ? `<button class="btn btn-glass" data-progress="${featured.id}" data-delta="1">+ Log ${featured.media === 'anime' ? 'episode' : 'chapter'}</button>` : ''}</div></div>${featured.status === 'current' ? `<div class="feature-progress"><div><span>Your progress</span><strong>${featured.progress || 0}<small> / ${featured.total || '?'}</small></strong></div><div class="progress-track"><i style="width:${featured.total ? Math.min(100, 100 * featured.progress / featured.total) : 0}%"></i></div><span>${featured.media === 'anime' ? 'episodes watched' : 'chapters read'}</span></div>` : ''}</section>` : `<section class="feature-banner feature-empty"><div class="feature-copy"><span class="feature-kicker"><i></i>THE FIRST PAGE</span><h2>Your next favorite<br>starts here.</h2><p>Keep the stories you love in one thoughtful little space.</p><button class="btn btn-primary" id="hero-add">＋ Find your first title</button></div><div class="empty-orbit" aria-hidden="true"><span>✦</span><i></i></div></section>`}<section class="stat-ribbon"><div class="stat-card stat-violet"><span class="stat-icon"><svg viewBox="0 0 24 24"><path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5"/></svg></span><div><div class="stat-value">${s.anime + s.manhwa}</div><div class="stat-name">Titles collected</div></div></div><div class="stat-card stat-blue"><span class="stat-icon"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg></span><div><div class="stat-value">${s.completed}</div><div class="stat-name">Stories completed</div></div></div><div class="stat-card stat-pink"><span class="stat-icon"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span><div><div class="stat-value">${s.episodes + s.chapters}</div><div class="stat-name">Episodes & chapters</div></div></div><div class="stat-card stat-ice"><span class="stat-icon"><svg viewBox="0 0 24 24"><path d="m12 2 2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z"/></svg></span><div><div class="stat-value">${s.avg}<small>/ 10</small></div><div class="stat-name">Average rating</div></div></div></section>${shelf('Currently watching & reading', current, 'current', 'Your place is saved automatically.')}${shelf('Recently added', recent, 'library')}${shelf('Recently completed', completed, 'completed', 'Stories you have reached the end of.')}`
}
function detailView(e) {
  if (!e) return '';
  const spoiler = (content, flag) => flag && content ? `<details class="spoiler"><summary>Reveal spoiler</summary><p>${esc(content)}</p></details>` : `<p>${content ? esc(content) : '<span class="row-sub">Nothing written yet.</span>'}</p>`;
  const updatedAt = e.updated_at?.endsWith('Z') ? e.updated_at : `${e.updated_at || ''}Z`;
  return `<article class="detail detail-redesign"><section class="detail-hero">${e.cover ? `<img class="detail-backdrop" src="${esc(e.cover)}" alt="" width="1200" height="600">` : ''}<div class="detail-veil"></div><div class="detail-content"><button class="back-link" data-view-link="library">← Back to library</button><div class="detail-feature">${e.cover ? `<img class="detail-cover" src="${esc(e.cover)}" alt="Cover for ${esc(e.title)}" width="360" height="510">` : `<div class="detail-cover cover-placeholder">${esc(e.title)}</div>`}<div class="detail-main"><p class="eyebrow">${e.media === 'anime' ? 'ANIME' : 'MANHWA'} <span class="detail-dot">✦</span> ${statusLabel(e.status, e.media)}</p><h1>${esc(e.title)}</h1><p class="alt-title">${(e.alt_titles || []).filter(a => a !== e.title).map(esc).join(' · ')}</p><div class="detail-meta">${e.year ? `<span>${e.year}</span>` : ''}${e.creator ? `<span>${esc(e.creator)}</span>` : ''}</div><p class="detail-description">${esc(e.description || 'No description added yet.')}</p><div class="detail-meta">${(e.genres || []).concat(e.tags || []).map(t => `<span class="detail-tag">${esc(t)}</span>`).join('')}</div><div class="detail-actions"><button class="btn btn-primary" data-edit="${e.id}">Edit title</button><button class="btn btn-glass" data-favorite="${e.id}">${e.favorite ? '♥ In your favorites' : '♡ Add to favorites'}</button><button class="text-button danger" data-delete="${e.id}">Delete title</button></div></div><div class="personal-score"><span>YOUR RATING</span><strong>${e.rating != null ? Number(e.rating).toFixed(1) : '—'}</strong><small>/ 10</small><div class="score-stars">${e.rating != null ? '★ ★ ★ ★ ★' : 'Not rated yet'}</div></div></div></div></section><div class="detail-grid detail-grid-redesign"><section class="detail-box progress-box"><div class="section-row"><h2>Your progress</h2><span class="status-orb">${statusLabel(e.status, e.media)}</span></div><div class="detail-fields"><div class="field"><label>Status<select data-save="${e.id}" data-field="status">${Object.entries(statusNames).map(([k, v]) => `<option value="${k}" ${e.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div><div class="field"><label>Your rating / 10<input data-save="${e.id}" data-field="rating" type="number" min="0" max="10" step="0.1" value="${e.rating ?? ''}" placeholder="Not rated"></label></div><div class="field"><label>${e.media === 'anime' ? 'Episodes watched' : 'Chapters read'}<input data-save="${e.id}" data-field="progress" type="number" min="0" value="${e.progress || 0}"></label></div><div class="field"><label>Total ${e.media === 'anime' ? 'episodes' : 'chapters'}<input data-save="${e.id}" data-field="total" type="number" min="0" value="${e.total ?? ''}" placeholder="Unknown"></label></div><div class="field"><label>Started<input data-save="${e.id}" data-field="started" type="date" value="${esc(e.started || '')}"></label></div><div class="field"><label>Completed<input data-save="${e.id}" data-field="completed" type="date" value="${esc(e.completed || '')}"></label></div></div></section><section class="detail-box review-box"><div class="section-row"><h2>Your review</h2><button class="text-button" data-edit="${e.id}">Edit</button></div>${spoiler(e.review, e.review_spoiler)}</section><section class="detail-box"><div class="section-row"><h2>Personal notes</h2><button class="text-button" data-edit="${e.id}">Edit</button></div>${spoiler(e.notes, e.notes_spoiler)}</section><section class="detail-box"><div class="section-row"><h2>About this title</h2><span class="row-sub">Last updated ${new Date(updatedAt).toLocaleDateString()}</span></div><p>${e.creator ? `${esc(e.creator)}<br>` : ''}${e.year || 'Year not set'}<br>${e.media === 'anime' ? 'Anime' : 'Manhwa'}</p></section></div></article>`
}
async function load() {
  const [me, lib, cols] = await Promise.all([api('/api/me'), api('/api/library'), api('/api/collections')]);
  state.user = me.user;
  state.entries = lib.entries;
  state.collections = cols.collections;
  if (usingLocalBackend) state.notifications = [];
  else {
    try { state.notifications = (await api('/api/social/notifications')).notifications; }
    catch { state.notifications = []; }
  }
  restoreRoute(false);
  if (['community', 'messages', 'discover', 'profile', 'notifications', 'admin'].includes(state.view)) {
    try { state.platformError = ''; await loadPlatformView(state.view, state); }
    catch (error) { state.platformError = error.message; }
  }
  render()
}
const pageViews = new Set(['dashboard', 'library', 'anime', 'manhwa', 'current', 'completed', 'planning', 'favorites', 'collections', 'statistics', 'community', 'messages', 'discover', 'profile', 'notifications', 'admin']);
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
    try { state.platformError = ''; await loadPlatformView(state.view, state); } catch (error) { state.platformError = error.message; toast(error.message); }
  }
  if (state.user) render();
});
function showAuth() {
  state.user = null;
  $('#app-loading').classList.add('hidden');
  $('#app').classList.add('hidden');
  $('#auth-screen').classList.remove('hidden');
  $('#auth-title').textContent = state.authMode === 'signin' ? 'Welcome back' : 'Create your account';
  $('#auth-caption').textContent = state.authMode === 'signin' ? 'Pick up where your last story left off.' : 'Choose a name, email, and password to keep your stories in sync.';
  $('#auth-submit').textContent = state.authMode === 'signin' ? 'Sign in' : 'Create account';
  $('#auth-pass').autocomplete = state.authMode === 'signin' ? 'current-password' : 'new-password';
  $('#auth-username-row').classList.toggle('hidden', !usingLocalBackend && state.authMode !== 'signup');
  $('#auth-displayname-row').classList.toggle('hidden', usingLocalBackend || state.authMode !== 'signup');
  $('#auth-email-row').classList.toggle('hidden', usingLocalBackend);
  $('#auth-user').required = usingLocalBackend || state.authMode === 'signup';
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
    await load()
  } catch (e) {
    $('#auth-error').textContent = e.message
  } finally {
    btn.disabled = false
  }
});
$('#auth-switch').onclick = () => {
  state.authMode = state.authMode === 'signin' ? 'signup' : 'signin';
  showAuth()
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
    await load()
  } catch (error) {
    showAuth();
    $('#auth-error').textContent = error.message;
  }
} init();
$('#navigation').addEventListener('click', e => {
  const b = e.target.closest('[data-view]');
  if (b) {
    state.view = b.dataset.view;
    state.detail = null;
    state.collection = null;
    state.filterTag = '';
    if (state.view === 'profile') state.profileId = state.user.id;
    state.platformError = '';
    loadPlatformView(state.view, state).then(render).catch(error => { state.platformError = error.message; render(); toast(error.message); });
  }
});
document.addEventListener('click', e => {
  if (e.target.closest('[data-random]')) {
    const choices = state.entries.filter(x => x.status === 'planning' && (state.surpriseMedia === 'all' || x.media === state.surpriseMedia) && (state.surpriseGenre === 'all' || (x.genres || []).includes(state.surpriseGenre)) && (x.rating == null || x.rating >= Number(state.surpriseMinimum)));
    if (!choices.length) { state.surprisePick = null; state.view = 'surprise'; render(); return; }
    const fresh = choices.filter(x => !state.surpriseSeen.includes(String(x.id)));
    const pool = fresh.length ? fresh : choices;
    const picked = pool[Math.floor(Math.random() * pool.length)];
    state.surprisePick = picked.id;
    state.surpriseSeen = fresh.length ? [...state.surpriseSeen, String(picked.id)] : [String(picked.id)];
    state.view = 'surprise';
    state.detail = null;
    render();
  }
});
document.addEventListener('click', async e => {
  if (e.target.closest('[data-retry-platform]')) {
    state.platformError = '';
    try { await loadPlatformView(state.view, state); }
    catch (error) { state.platformError = error.message; }
    render();
    return;
  }
  const discoverAdd = e.target.closest('[data-add-discover]');
  if (discoverAdd) {
    const recommendation = [...Object.values(state.platform.recommendations || {}).flatMap(section => [...(section.matched || []), ...(section.trending || []), ...(section.popular || [])])].find(item => String(item.external_id) === discoverAdd.dataset.addDiscover);
    if (recommendation) {
      state.editId = null;
      fillEditor({ ...recommendation, status: 'planning', progress: 0, genres: recommendation.genres || [], tags: [], alt_titles: recommendation.alt_titles || [] });
      $('#modal-title').textContent = 'Add recommended title';
      $('#editor').classList.remove('hidden');
      titleDialog.showModal();
    }
    return;
  }
  if (await handlePlatformClick(e, state, async (reload = true) => { if (reload) await loadPlatformView(state.view, state); render(); }, toast)) return;
  const d = e.target.closest('[data-detail]');
  if (d) {
    state.detail = state.entries.find(x => String(x.id) === d.dataset.detail);
    state.view = 'detail';
    render();
    return
  }
  const v = e.target.closest('[data-view-link]');
  if (v) {
    state.view = v.dataset.viewLink;
    state.detail = null;
    state.collection = null;
    render();
    return
  }
  const p = e.target.closest('[data-progress]');
  if (p) {
    const x = state.entries.find(z => String(z.id) === p.dataset.progress);
    if (x) try {
      await save(x.id, { progress: Math.max(0, (x.progress || 0) + Number(p.dataset.delta)) });
      toast('Progress saved')
    } catch (err) {
      toast(err.message)
    }
    return
  }
  const f = e.target.closest('[data-favorite]');
  if (f) {
    const x = state.entries.find(z => String(z.id) === f.dataset.favorite);
    if (x) try {
      await save(x.id, { favorite: !x.favorite });
      toast(x.favorite ? 'Removed from favorites' : 'Added to favorites')
    } catch (err) {
      toast(err.message)
    }
    return
  }
  const ed = e.target.closest('[data-edit]');
  if (ed) {
    openEditor(state.entries.find(x => String(x.id) === ed.dataset.edit));
    return
  }
  const del = e.target.closest('[data-delete]');
  if (del) {
    if (confirm('Delete this title and its personal tracking?')) try {
      await api(`/api/library/${del.dataset.delete}`, { method: 'DELETE' });
      state.entries = state.entries.filter(x => String(x.id) !== del.dataset.delete);
      state.detail = null;
      state.view = 'library';
      render();
      toast('Title deleted')
    } catch (err) {
      toast(err.message)
    }
    return
  }
  if (e.target.closest('#add-open,#hero-add,#library-add')) {
    openAdd();
    return
  }
  if (e.target.closest('#settings-open,#settings-open-top')) {
    openProfile();
    return
  }
  if (e.target.closest('#new-collection')) {
    $('#collection-dialog').showModal();
    $('#collection-name').focus();
    return
  }
  const oc = e.target.closest('[data-open-collection]');
  if (oc) {
    state.collection = state.collections.find(c => String(c.id) === oc.dataset.openCollection);
    render();
    return
  }
  const dc = e.target.closest('[data-delete-collection]');
  if (dc) {
    if (confirm('Delete this collection? Titles in your library will stay.')) {
      await api(`/api/collections/${dc.dataset.deleteCollection}`, { method: 'DELETE' });
      state.collections = state.collections.filter(c => String(c.id) !== dc.dataset.deleteCollection);
      render()
    }
    return
  }
  const tg = e.target.closest('[data-tag]');
  if (tg) {
    state.filterTag = tg.dataset.tag;
    render();
    return
  }
  const ex = e.target.closest('#export-data');
  if (ex) exportData();
});
$('#content').addEventListener('change', async e => {
  if (handlePlatformChange(e, state, async () => { await loadPlatformView(state.view, state); render(); })) return;
  const inp = e.target.closest('[data-save]');
  if (inp) {
    const value = inp.type === 'number' ? (inp.value === '' ? null : Number(inp.value)) : inp.value;
    try {
      await save(inp.dataset.save, { [inp.dataset.field]: value });
      toast('Saved')
    } catch (err) {
      toast(err.message)
    }
    return
  }
  if (e.target.id === 'filter-status') {
    state.filterStatus = e.target.value;
    render()
  }
  if (e.target.id === 'filter-media') {
    state.filterMedia = e.target.value;
    render()
  }
  if (e.target.id === 'sort-order') {
    state.sort = e.target.value;
    render()
  }
  if (e.target.id === 'collection-title-search' && e.target.value) {
    const item = state.entries.find(entry => entry.title.toLocaleLowerCase() === e.target.value.trim().toLocaleLowerCase());
    if (!item) { toast('Choose a title from your library suggestions.'); return; }
    const c = state.collection;
    if (c.entry_ids.map(String).includes(String(item.id))) { toast('That title is already in this collection.'); return; }
    try {
      await api(`/api/collections/${c.id}`, { method: 'PATCH', body: JSON.stringify({ entry_ids: [...c.entry_ids, item.id] }) });
      state.collections = await api('/api/collections').then(x => x.collections);
      state.collection = state.collections.find(x => String(x.id) === String(c.id));
      render();
      toast('Added to collection');
    } catch (error) { toast(error.message); }
    return;
  }
  if (['surprise-media', 'surprise-genre', 'surprise-minimum'].includes(e.target.id)) {
    state.surpriseMedia = $('#surprise-media')?.value || 'all';
    state.surpriseGenre = $('#surprise-genre')?.value || 'all';
    state.surpriseMinimum = Number($('#surprise-minimum')?.value || 0);
    state.surprisePick = null;
    render();
  }
});
$('#content').addEventListener('input', e => {
  if (e.target.id === 'library-search') {
    state.query = e.target.value;
    render();
    const f = $('#library-search');
    f?.focus();
    f?.setSelectionRange(state.query.length, state.query.length)
  }
});
$('#content').addEventListener('submit', async e => {
  if (await handlePlatformSubmit(e, state, async (reload = true) => { if (reload) await loadPlatformView(state.view, state); render(); }, toast)) return;
});
$('#global-search').addEventListener('input', e => {
  state.query = e.target.value;
  if (state.view === 'dashboard') state.view = 'library';
  render();
  const i = $('#library-search');
  if (i) {
    i.focus();
    i.setSelectionRange(i.value.length, i.value.length)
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
    toast('Collection created')
  } catch (err) {
    toast(err.message)
  }
};
function openProfile() {
  const favoriteChoices = [
    ['profile-favorite-anime', 'anime', state.user.favoriteAnime || ''],
    ['profile-favorite-manhwa', 'manhwa', state.user.favoriteManhwa || '']
  ];
  for (const [id, media, selected] of favoriteChoices) {
    const current = document.getElementById(id);
    const select = document.createElement('select');
    select.id = id;
    select.add(new Option('No favorite selected', ''));
    for (const entry of state.entries.filter(item => item.media === media)) select.add(new Option(entry.title, entry.title));
    if ([...select.options].some(option => option.value === selected)) select.value = selected;
    current.replaceWith(select);
  }
  $('#profile-username').value = state.user.username;
  $('#profile-display-name').value = state.user.displayName || state.user.username;
  $('#profile-avatar').value = state.user.avatar || '';
  $('#profile-banner').value = state.user.banner || '';
  $('#profile-bio').value = state.user.bio || '';
  $('#profile-favorite-anime').value = state.user.favoriteAnime || '';
  $('#profile-favorite-manhwa').value = state.user.favoriteManhwa || '';
  $('#profile-public').checked = state.user.profilePublic !== false;
  $('#library-public').checked = state.user.libraryPublic === true;
  $('#activity-public').checked = state.user.showActivity !== false;
  $('#profile-dialog').showModal()
}
$('#profile-form').onsubmit = async e => {
  e.preventDefault();
  try {
    const d = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ username: $('#profile-username').value, displayName: $('#profile-display-name').value, bio: $('#profile-bio').value, avatar: $('#profile-avatar').value, banner: $('#profile-banner').value, favoriteAnime: $('#profile-favorite-anime').value, favoriteManhwa: $('#profile-favorite-manhwa').value, profilePublic: $('#profile-public').checked, libraryPublic: $('#library-public').checked, showActivity: $('#activity-public').checked }) });
    state.user = d.user;
    if (state.view === 'profile' && state.profileId === state.user.id) await loadPlatformView('profile', state);
    $('#profile-dialog').close();
    render();
    toast(d.warning || 'Profile saved')
  } catch (err) {
    toast(err.message)
  }
};
$('#signout').onclick = async () => {
  await api('/api/auth/signout', { method: 'POST' });
  state.entries = [];
  state.collections = [];
  state.authMode = 'signin';
  $('#profile-dialog').close();
  showAuth()
};
function exportData() {
  const data = { format: 'aurelis-archive', version: 1, exported_at: new Date().toISOString(), entries: state.entries, collections: state.collections };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = 'aurelis-archive-library.json';
  a.click();
  URL.revokeObjectURL(a.href)
}
function exportCsv() {
  const fields = ['title', 'media', 'status', 'year', 'creator', 'rating', 'progress', 'total', 'genres', 'tags', 'favorite', 'review', 'review_spoiler', 'notes', 'notes_spoiler'];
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
      ? { entries: parseCsv(fileText).map(row => ({ ...row, year: row.year ? Number(row.year) : null, rating: row.rating ? Number(row.rating) : null, progress: row.progress ? Number(row.progress) : 0, total: row.total ? Number(row.total) : null, genres: row.genres ? row.genres.split('|').map(item => item.trim()).filter(Boolean) : [], tags: row.tags ? row.tags.split('|').map(item => item.trim()).filter(Boolean) : [], favorite: row.favorite === true || row.favorite === 'true', review_spoiler: row.review_spoiler === true || row.review_spoiler === 'true', notes_spoiler: row.notes_spoiler === true || row.notes_spoiler === 'true' })) }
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
        count++
      } catch (err) {
        if (!err.message.includes('already in your library')) throw err
      }
    }
    const cols = Array.isArray(data.collections) ? data.collections : [];
    for (const c of cols) {
      const created = await api('/api/collections', { method: 'POST', body: JSON.stringify({ name: c.name }) });
      const ids = (c.entry_ids || []).map(id => data.entries.find(x => x.id === id)).filter(Boolean).map(x => state.entries.find(y => y.title === x.title)?.id).filter(Boolean);
      if (ids.length) await api(`/api/collections/${created.id}`, { method: 'PATCH', body: JSON.stringify({ entry_ids: ids }) })
    }
    await load();
    toast(`Imported ${count} title${count === 1 ? '' : 's'}`)
  } catch (err) {
    toast(err.message)
  } finally {
    e.target.value = ''
  }
};

const titleDialog = $('#title-dialog'); let searchTimer;
function openAdd() {
  state.editId = null;
  $('#modal-title').textContent = 'Add a title';
  $('#editor').classList.add('hidden');
  $('#search-results').innerHTML = '';
  $('#title-query').value = '';
  titleDialog.showModal();
  $('#title-query').focus()
}
function openEditor(entry) {
  state.editId = entry?.id || null;
  $('#modal-title').textContent = entry ? 'Edit title' : 'Add a title';
  $('#search-results').innerHTML = '';
  $('#editor').classList.remove('hidden');
  fillEditor(entry || { media: 'anime', status: 'planning', genres: [], tags: [], alt_titles: [], progress: 0 });
  titleDialog.showModal()
}
$('#manual-entry').onclick = () => openEditor(null);
$('#title-query').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = $('#title-query').value.trim();
  if (q.length < 2) {
    $('#search-results').innerHTML = '';
    return
  }
  $('#search-results').innerHTML = '<div class="search-loading"><span></span><span></span><span></span></div>';
  searchTimer = setTimeout(async () => {
    try {
      const d = await api(`/api/search?q=${encodeURIComponent(q)}`);
      $('#search-results').innerHTML = d.results.length ? d.results.map((x, i) => `<div class="search-result">${x.cover ? `<img src="${esc(x.cover)}" alt="">` : ''}<div><strong>${esc(x.title)}</strong><small>${x.year || 'Year unknown'} · ${x.media === 'anime' ? 'Anime' : 'Manhwa'} · ${(x.genres || []).slice(0, 3).map(esc).join(', ')}</small></div><button class="btn btn-subtle" data-pick="${i}">Add</button></div>`).join('') : '<div class="empty"><strong>No matches found.</strong>Try another search or add the title manually.</div>';
      $('#search-results').dataset.results = JSON.stringify(d.results)
    } catch (err) {
      $('#search-results').innerHTML = `<div class="empty"><strong>Search is unavailable.</strong>${esc(err.message)} You can add the title manually.</div>`
    }
  }, 350)
});
$('#search-results').addEventListener('click', e => {
  const b = e.target.closest('[data-pick]');
  if (!b) return;
  const x = JSON.parse($('#search-results').dataset.results)[Number(b.dataset.pick)];
  fillEditor({ ...x, status: 'planning', progress: 0, genres: x.genres || [], tags: [], alt_titles: x.alt_titles || [] });
  $('#editor').classList.remove('hidden');
  $('#modal-title').textContent = 'Review title details'
});
function fillEditor(x) {
  const edit = !!state.editId;
  const metadataReadOnly = Boolean(x.external_id);
  const metadataLock = metadataReadOnly ? 'readonly aria-readonly="true"' : '';
  const metadataNote = metadataReadOnly ? `<p class="hint editor-wide">Official title details are from AniList and are locked to prevent accidental edits. Your rating, progress, notes, tags, review, and reading link stay editable. <a href="${esc(x.source_url || `https://anilist.co/${x.media === 'anime' ? 'anime' : 'manga'}/${encodeURIComponent(x.external_id)}`)}" target="_blank" rel="noopener noreferrer">View source</a></p>` : '<p class="hint editor-wide">Manually entered title · you can edit its metadata at any time.</p>';
  $('#editor').innerHTML = `<form id="title-form"><div class="editor-grid">${metadataNote}<label>Title<input name="title" required value="${esc(x.title || '')}" ${metadataLock}></label><label>Format<select name="media"><option value="anime" ${x.media === 'anime' ? 'selected' : ''}>Anime</option><option value="manhwa" ${x.media === 'manhwa' ? 'selected' : ''}>Manhwa</option></select></label><label>Status<select name="status">${Object.entries(statusNames).map(([k, v]) => `<option value="${k}" ${x.status === k ? 'selected' : ''}>${k === 'planning' ? planLabel(x.media) : v}</option>`).join('')}</select></label><label>Your rating / 10<input name="rating" type="number" min="0" max="10" step="0.1" value="${x.rating ?? ''}" placeholder="Not rated"></label><label>Cover image URL<input name="cover" value="${esc(x.cover || '')}" placeholder="https://…" ${metadataLock}></label><label>Release year<input name="year" type="number" value="${x.year || ''}" ${metadataLock}></label><label>Author, artist, or studio<input name="creator" value="${esc(x.creator || '')}" ${metadataLock}></label><label>Genres<input name="genres" value="${esc((x.genres || []).join(', '))}" placeholder="Fantasy, Romance" ${metadataLock}></label><label>Custom tags<input name="tags" value="${esc((x.tags || []).join(', '))}" placeholder="comfort read, top ten"></label><label>Alternative titles<input name="alt_titles" value="${esc((x.alt_titles || []).join(', '))}" ${metadataLock}></label><label>Current progress<input name="progress" type="number" min="0" value="${x.progress || 0}"></label><label>Total episodes or chapters<input name="total" type="number" min="0" value="${x.total ?? ''}" ${metadataLock}></label><label class="editor-wide">Description<textarea name="description" rows="3" ${metadataLock}>${esc(x.description || '')}</textarea></label><label class="editor-wide">Personal notes<textarea name="notes" rows="3" placeholder="What do you want to remember?">${esc(x.notes || '')}</textarea></label><div class="checks editor-wide"><label><input name="notes_spoiler" type="checkbox" ${x.notes_spoiler ? 'checked' : ''}> Notes contain spoilers</label><label><input name="favorite" type="checkbox" ${x.favorite ? 'checked' : ''}> Favorite</label></div><label class="editor-wide">Your review<textarea name="review" rows="4" placeholder="Your thoughts, in your own words…">${esc(x.review || '')}</textarea></label><div class="checks editor-wide"><label><input name="review_spoiler" type="checkbox" ${x.review_spoiler ? 'checked' : ''}> Review contains spoilers</label></div><label>Started<input name="started" type="date" value="${esc(x.started || '')}"></label><label>Completed<input name="completed" type="date" value="${esc(x.completed || '')}"></label><input type="hidden" name="external_id" value="${esc(x.external_id || '')}"></div><div class="editor-actions"><button type="button" class="btn btn-subtle" id="editor-cancel">Cancel</button><button class="btn btn-primary">${edit ? 'Save changes' : 'Add to library'}</button></div></form>`;
  if (x.media === 'manhwa') {
    const label = document.createElement('label');
    label.className = 'editor-wide';
    label.innerHTML = 'Where you read it<input name="reading_url" type="url" placeholder="https://…">';
    label.querySelector('input').value = x.reading_url || '';
    $('#title-form .editor-grid').append(label);
  }
  $('#editor-cancel').onclick = () => {
    $('#editor').classList.add('hidden')
  };
  $('#title-form').onsubmit = async ev => {
    ev.preventDefault();
    const fd = new FormData(ev.target), o = Object.fromEntries(fd.entries());
    for (const k of ['genres', 'tags', 'alt_titles']) o[k] = o[k] ? o[k].split(',').map(t => t.trim()).filter(Boolean) : [];
    for (const k of ['notes_spoiler', 'review_spoiler', 'favorite']) o[k] = fd.has(k);
    for (const k of ['rating', 'progress', 'total', 'year']) o[k] = o[k] === '' ? null : Number(o[k]);
    try {
      if (state.editId) {
        const { entry } = await api(`/api/library/${state.editId}`, { method: 'PATCH', body: JSON.stringify(o) });
        state.entries = state.entries.map(e => e.id === entry.id ? entry : e);
        state.detail = entry
      } else {
        const { entry } = await api('/api/library', { method: 'POST', body: JSON.stringify(o) });
        state.entries.unshift(entry)
      }
      titleDialog.close();
      state.view = state.editId ? 'detail' : 'library';
      render();
      toast(state.editId ? 'Changes saved' : 'Added to your library')
    } catch (err) {
      toast(err.message)
    }
  }
}

$('#profile-dialog').addEventListener('click', e => {
  if (e.target === e.currentTarget) e.currentTarget.close()
});
document.addEventListener('keydown', e => {
  if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
    openAdd()
  }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
    e.preventDefault();
    $('#global-search').focus()
  }
  if (e.key === 'Escape' && titleDialog.open) titleDialog.close()
});

function libraryView() {

  const entries = filtered();

  const title = { library: 'My library', anime: 'Anime collection', manhwa: 'Manhwa collection', current: 'In progress', completed: 'Completed stories', planning: `${planLabel(state.filterMedia === 'all' ? null : state.filterMedia)} list`, favorites: 'Your favorites' }[state.view] || 'My library';

  const lead = entries[0], side = entries.slice(1, 3), tags = [...new Set(entries.flatMap(e => (e.genres || []).concat(e.tags || [])))].sort();

  const countLabel = `${entries.length} ${entries.length === 1 ? 'title' : 'titles'}`;

  return `<section class="library-masthead"><div class="library-intro"><p class="eyebrow">${state.view === 'anime' ? 'THE ANIME SHELF' : state.view === 'manhwa' ? 'THE MANHWA SHELF' : state.view === 'favorites' ? 'KEPT CLOSE' : 'YOUR PERSONAL COLLECTION'}</p><h1>${title}</h1><p class="library-summary">${countLabel} in this view${state.query ? ` for “${esc(state.query)}”` : ''}. Every rating, note, and next chapter belongs to you.</p><div class="library-metrics"><span><b>${state.entries.filter(e => e.status === 'current').length}</b> in progress</span><i></i><span><b>${state.entries.filter(e => e.status === 'completed').length}</b> completed</span></div><button class="btn btn-primary" id="library-add">＋ Add a title</button></div><div class="library-artboard">${lead?.cover ? `<img class="library-feature-cover" src="${esc(lead.cover)}" alt="Cover for ${esc(lead.title)}" data-detail="${lead.id}" width="360" height="510">` : lead ? `<div class="library-feature-cover cover-placeholder" data-detail="${lead.id}">${esc(lead.title)}</div>` : `<div class="art-orbit" aria-hidden="true"><i></i><span>✦</span></div>`}${side.map((e, i) => e.cover ? `<img class="library-side-cover side-${i + 1}" src="${esc(e.cover)}" alt="Cover for ${esc(e.title)}" data-detail="${e.id}" loading="lazy" width="280" height="400">` : `<div class="library-side-cover side-${i + 1} cover-placeholder" data-detail="${e.id}">${esc(e.title)}</div>`).join('')}<div class="art-caption"><span>${lead ? esc(lead.media === 'anime' ? 'FEATURED ANIME' : 'FEATURED MANHWA') : 'A SHELF FOR YOUR STORIES'}</span><strong>${lead ? esc(lead.title) : 'Your collection begins here'}</strong>${lead?.rating != null ? `<small>★ ${Number(lead.rating).toFixed(1)} / 10</small>` : ''}</div><div class="art-glow"></div></div></section><section class="library-controls"><div class="library-toolbar"><label class="filter-search"><span aria-hidden="true">⌕</span><input id="library-search" value="${esc(state.query)}" aria-label="Search titles, notes, and reviews" placeholder="Search titles, notes, reviews"></label><select id="filter-status" class="select-control" aria-label="Filter by status"><option value="all">All statuses</option>${Object.entries(statusNames).map(([k, v]) => `<option value="${k}" ${state.filterStatus === k ? 'selected' : ''}>${v}</option>`).join('')}</select><select id="filter-media" class="select-control" aria-label="Filter by format"><option value="all">All formats</option><option value="anime" ${state.filterMedia === 'anime' ? 'selected' : ''}>Anime</option><option value="manhwa" ${state.filterMedia === 'manhwa' ? 'selected' : ''}>Manhwa</option></select><select id="sort-order" class="select-control" aria-label="Sort titles"><option value="updated" ${state.sort === 'updated' ? 'selected' : ''}>Recently updated</option><option value="added" ${state.sort === 'added' ? 'selected' : ''}>Recently added</option><option value="alphabet" ${state.sort === 'alphabet' ? 'selected' : ''}>Title A–Z</option><option value="reverse" ${state.sort === 'reverse' ? 'selected' : ''}>Title Z–A</option><option value="high" ${state.sort === 'high' ? 'selected' : ''}>Highest rated</option><option value="low" ${state.sort === 'low' ? 'selected' : ''}>Lowest rated</option><option value="progress" ${state.sort === 'progress' ? 'selected' : ''}>Most progress</option><option value="completed" ${state.sort === 'completed' ? 'selected' : ''}>Recently completed</option></select></div>${tags.length ? `<div class="genre-filter"><span>Explore by</span><button class="filter-chip ${!state.filterTag ? 'active' : ''}" data-tag="">Everything</button>${tags.map(t => `<button class="filter-chip ${state.filterTag === t ? 'active' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}</section><section class="library-results"><div class="results-heading"><div><p class="eyebrow">THE COLLECTION</p><h2>${state.filterTag ? esc(state.filterTag) : state.query ? 'Search results' : 'All titles'} <span>${entries.length}</span></h2></div><p>Sorted by ${({ updated: 'recently updated', added: 'recently added', alphabet: 'title A–Z', reverse: 'title Z–A', high: 'highest rating', low: 'lowest rating', progress: 'most progress', completed: 'recently completed' })[state.sort]}</p></div>${entries.length ? `<div class="card-grid">${entries.map(card).join('')}</div>` : `<div class="library-empty"><div class="empty-mark">✦</div><h3>${state.query || state.filterTag ? 'Nothing matches this view yet.' : 'This shelf is waiting for a story.'}</h3><p>${state.query || state.filterTag ? 'Try another title, tag, or filter.' : 'Search a title or add one manually to start your collection.'}</p><button class="btn btn-subtle" id="library-add">Add a title</button></div>`}</section>`;

}

function render() {

  if (!state.user) return;
  $('#app-loading').classList.add('hidden');

  $('#app').classList.remove('hidden');
  $('#auth-screen').classList.add('hidden');
  $('#profile-name').textContent = state.user.username;

  const av = state.user.avatar;
  $('#avatar-mini').innerHTML = av ? `<img src="${esc(av)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover">` : esc(state.user.username[0].toUpperCase());
  $('#settings-open-top').textContent = state.user.username[0].toUpperCase();
  $('#library-count').textContent = state.entries.length;
  const unreadNotifications = state.notifications.filter(item => !item.read).length;
  $('#notification-count').textContent = unreadNotifications;
  $('#notification-count').classList.toggle('hidden', unreadNotifications === 0);

  const labels = { dashboard: 'Overview', library: 'My library', anime: 'Anime', manhwa: 'Manhwa', current: 'In progress', completed: 'Completed', planning: 'Plan to Watch / Read', surprise: 'Surprise me', favorites: 'Favorites', collections: 'Collections', statistics: 'Statistics', community: 'Community', messages: 'Messages', discover: 'Discover', notifications: 'Notifications', profile: 'My profile', admin: 'Admin center', detail: state.detail?.title || 'Title' };

  $('#view-label').textContent = labels[state.view] || 'Collections';
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === state.view));
  $('#navigation [data-random]')?.classList.toggle('active', state.view === 'surprise');
  $('#global-search').value = state.query;
  $('#admin-nav').classList.toggle('hidden', !state.user.admin && String(state.user.email || '').toLowerCase() !== 'aravraina09@gmail.com');

  const isPlatform = ['community', 'messages', 'discover', 'profile', 'notifications', 'admin'].includes(state.view);
  const out = isPlatform ? platformView(state) : state.view === 'dashboard' ? dashboard() : state.view === 'statistics' ? statistics() : state.view === 'surprise' ? surpriseView() : state.view === 'collections' ? state.collection ? collectionDetail(state.collection) : collectionsView() : state.view === 'detail' ? detailView(state.detail) : libraryView();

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
    } catch { /* Malformed legacy URLs are omitted from the detail actions. */ }
  }
  void content.offsetWidth;
  content.classList.add('page-enter');

  if (state.view === 'dashboard') {
    const favorites = sorted(state.entries.filter(e => e.favorite)).slice(0, 5);
    if (favorites.length) content.insertAdjacentHTML('beforeend', `<section class="shelf-section favorite-shelf"><div class="section-row"><div><h2>Saved favorites</h2><p>The titles you want to keep close.</p></div><button class="quiet-link" data-view-link="favorites">See all <span aria-hidden="true">↗</span></button></div><div class="shelf-track">${favorites.map(card).join('')}</div></section>`)
  }
  syncRoute();
}
