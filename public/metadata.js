const MEMORY_CACHE = new Map();
const SEARCH_TTL_MS = 30 * 60 * 1000;
const DISCOVER_TTL_MS = 45 * 60 * 1000;
const RATE_LIMIT_UNTIL = new Map();

export function normalizeTitleKey(value) {
  return String(value || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function stripHtml(text) {
  return String(text || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readCache(key, ttl) {
  const mem = MEMORY_CACHE.get(key);
  if (mem && Date.now() - mem.savedAt < ttl) return mem.value;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Date.now() - parsed.savedAt < ttl) {
          MEMORY_CACHE.set(key, parsed);
          return parsed.value;
        }
      }
    }
  } catch { /* Ignore storage quota or SSR absence. */ }
  return null;
}

function writeCache(key, value) {
  const record = { savedAt: Date.now(), value };
  MEMORY_CACHE.set(key, record);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(key, JSON.stringify(record));
    }
  } catch { /* Ignore full storage. */ }
}

function isRateLimited(source) {
  return (RATE_LIMIT_UNTIL.get(source) || 0) > Date.now();
}

function noteRateLimit(source, retryAfterSeconds = 30) {
  RATE_LIMIT_UNTIL.set(source, Date.now() + Math.max(5, Number(retryAfterSeconds) || 30) * 1000);
}

function normalizeStatus(raw) {
  const value = String(raw || '').toUpperCase();
  if (['FINISHED', 'FINISHED AIRING', 'FINISHED PUBLISHING', 'COMPLETED'].includes(value)) return 'FINISHED';
  if (['RELEASING', 'CURRENTLY AIRING', 'PUBLISHING', 'ONGOING'].includes(value)) return 'RELEASING';
  if (['HIATUS', 'ON HIATUS'].includes(value)) return 'HIATUS';
  if (['CANCELLED', 'DISCONTINUED'].includes(value)) return 'CANCELLED';
  if (['NOT_YET_RELEASED', 'NOT YET AIRED', 'NOT YET PUBLISHED', 'UPCOMING'].includes(value)) return 'NOT_YET_RELEASED';
  return value || '';
}

function mapAniListMedia(item) {
  const isManhwa = ['MANGA', 'ONE_SHOT', 'NOVEL'].includes(item.format) || item.type === 'MANGA';
  const studios = (item.studios?.nodes || []).map(s => s.name).filter(Boolean);
  const staffList = (item.staff?.edges || [])
    .filter(edge => /story|art|author|artist|writer|original creator/i.test(edge.role || ''))
    .map(edge => edge.node?.name?.full)
    .filter(Boolean);
  const fallbackStaff = (item.staff?.edges || []).slice(0, 2).map(edge => edge.node?.name?.full).filter(Boolean);
  const creator = studios.length
    ? studios.join(', ')
    : [...new Set(staffList.length ? staffList : fallbackStaff)].slice(0, 3).join(', ');
  const altTitles = [...new Set([
    item.title?.english,
    item.title?.romaji,
    item.title?.native,
    ...(Array.isArray(item.synonyms) ? item.synonyms : [])
  ].filter(Boolean))];
  const primaryTitle = item.title?.english || item.title?.romaji || item.title?.native || 'Untitled';
  const releaseStatus = normalizeStatus(item.status);
  const rawTotal = isManhwa ? item.chapters : item.episodes;
  const total = Number.isFinite(Number(rawTotal)) && Number(rawTotal) > 0 ? Number(rawTotal) : null;

  return {
    id: `anilist-${item.id}`,
    external_id: String(item.id),
    source_name: 'AniList',
    source_url: item.siteUrl || `https://anilist.co/${isManhwa ? 'manga' : 'anime'}/${item.id}`,
    title: primaryTitle,
    alt_titles: altTitles.filter(t => t !== primaryTitle).slice(0, 25),
    media: isManhwa ? 'manhwa' : 'anime',
    format: item.format || '',
    country: item.countryOfOrigin || '',
    description: stripHtml(item.description),
    year: item.startDate?.year || null,
    release_status: releaseStatus,
    cover: item.coverImage?.extraLarge || item.coverImage?.large || '',
    genres: (item.genres || []).slice(0, 20),
    creator,
    publishers: '',
    total,
    external_rating: item.averageScore == null ? null : Math.round((item.averageScore / 10) * 10) / 10,
    popularity: Number(item.popularity || 0)
  };
}

async function queryAniList(search, mediaFilter = 'all') {
  if (isRateLimited('anilist')) return [];
  const typeClause = mediaFilter === 'anime' ? ', type: ANIME' : mediaFilter === 'manhwa' ? ', type: MANGA' : '';
  const query = `query ($search: String) {
    Page(perPage: 16) {
      media(search: $search, sort: SEARCH_MATCH${typeClause}, isAdult: false) {
        id siteUrl type format countryOfOrigin status
        title { romaji english native }
        synonyms
        description(asHtml: false)
        startDate { year }
        genres averageScore popularity
        coverImage { extraLarge large }
        studios(isMain: true) { nodes { name } }
        staff(perPage: 10, sort: RELEVANCE) { edges { role node { name { full } } } }
        chapters episodes
      }
    }
  }`;
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { search } })
  });
  if (res.status === 429) {
    noteRateLimit('anilist', res.headers.get('Retry-After') || 45);
    return [];
  }
  if (!res.ok) throw new Error('AniList search failed');
  const json = await res.json();
  return (json.data?.Page?.media || []).map(mapAniListMedia);
}

function mapJikanItem(item, media) {
  const primaryTitle = item.title_english || item.title || 'Untitled';
  const altTitles = [...new Set([
    item.title,
    item.title_english,
    item.title_japanese,
    ...(Array.isArray(item.title_synonyms) ? item.title_synonyms : [])
  ].filter(Boolean))].filter(t => t !== primaryTitle);
  const creator = media === 'anime'
    ? (item.studios || []).map(s => s.name).filter(Boolean).join(', ')
    : (item.authors || []).map(a => a.name).filter(Boolean).join(', ');
  const publishers = media === 'anime'
    ? [...(item.producers || []), ...(item.licensors || [])].map(p => p.name).filter(Boolean).slice(0, 4).join(', ')
    : (item.serializations || []).map(s => s.name).filter(Boolean).slice(0, 4).join(', ');
  const genres = [...new Set([...(item.genres || []), ...(item.themes || [])].map(g => g.name).filter(Boolean))];
  const year = media === 'anime' ? item.aired?.prop?.from?.year : item.published?.prop?.from?.year;
  const rawTotal = media === 'anime' ? item.episodes : item.chapters;
  const total = Number.isFinite(Number(rawTotal)) && Number(rawTotal) > 0 ? Number(rawTotal) : null;
  return {
    id: `jikan-${media}-${item.mal_id}`,
    external_id: `mal:${media}:${item.mal_id}`,
    source_name: 'Jikan (MAL)',
    source_url: item.url || '',
    title: primaryTitle,
    alt_titles: altTitles.slice(0, 25),
    media,
    format: item.type || '',
    country: item.type === 'Manhwa' ? 'KR' : item.type === 'Manhua' ? 'CN' : '',
    description: stripHtml(item.synopsis),
    year: year || null,
    release_status: normalizeStatus(item.status),
    cover: item.images?.webp?.large_image_url || item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '',
    genres: genres.slice(0, 20),
    creator,
    publishers,
    total,
    external_rating: item.score == null ? null : Math.round(Number(item.score) * 10) / 10,
    popularity: Number(item.members || 0)
  };
}

async function queryJikan(search, mediaFilter = 'all') {
  if (isRateLimited('jikan')) return [];
  const targets = mediaFilter === 'anime' ? ['anime'] : mediaFilter === 'manhwa' ? ['manga'] : ['anime', 'manga'];
  const out = [];
  for (const kind of targets) {
    const endpoint = `https://api.jikan.moe/v4/${kind}?q=${encodeURIComponent(search)}&limit=8&sfw=true`;
    const res = await fetch(endpoint, { headers: { Accept: 'application/json' } });
    if (res.status === 429) {
      noteRateLimit('jikan', 20);
      break;
    }
    if (!res.ok) continue;
    const json = await res.json();
    for (const row of (json.data || [])) {
      out.push(mapJikanItem(row, kind === 'anime' ? 'anime' : 'manhwa'));
    }
  }
  return out;
}

function pickLocalizedValue(obj) {
  if (!obj || typeof obj !== 'object') return '';
  return obj.en || obj['en-us'] || obj['ja-ro'] || obj['ko-ro'] || Object.values(obj).find(Boolean) || '';
}

async function queryMangaDex(search, mediaFilter = 'all') {
  if (mediaFilter === 'anime' || isRateLimited('mangadex')) return [];
  const params = new URLSearchParams({
    title: search,
    limit: '10',
    'order[relevance]': 'desc'
  });
  for (const inc of ['cover_art', 'author', 'artist']) params.append('includes[]', inc);
  for (const rating of ['safe', 'suggestive']) params.append('contentRating[]', rating);
  const res = await fetch(`https://api.mangadex.org/manga?${params.toString()}`, {
    headers: { Accept: 'application/json' }
  });
  if (res.status === 429) {
    noteRateLimit('mangadex', 20);
    return [];
  }
  if (!res.ok) return [];
  const json = await res.json();
  return (json.data || []).map(item => {
    const attr = item.attributes || {};
    const primaryTitle = pickLocalizedValue(attr.title) || 'Untitled';
    const altTitles = [...new Set([
      ...Object.values(attr.title || {}),
      ...(attr.altTitles || []).flatMap(map => Object.values(map || {}))
    ].filter(Boolean))].filter(t => t !== primaryTitle);
    const rels = item.relationships || [];
    const coverFile = rels.find(r => r.type === 'cover_art')?.attributes?.fileName;
    const cover = coverFile ? `https://uploads.mangadex.org/covers/${item.id}/${coverFile}.512.jpg` : '';
    const creators = [...new Set(
      rels.filter(r => r.type === 'author' || r.type === 'artist')
        .map(r => r.attributes?.name)
        .filter(Boolean)
    )];
    const genres = (attr.tags || [])
      .map(t => pickLocalizedValue(t.attributes?.name))
      .filter(Boolean)
      .slice(0, 20);
    const releaseStatus = normalizeStatus(attr.status);
    const parsedTotal = Number(attr.lastChapter);
    const total = releaseStatus === 'FINISHED' && Number.isFinite(parsedTotal) && parsedTotal > 0 ? Math.floor(parsedTotal) : null;
    return {
      id: `mangadex-${item.id}`,
      external_id: `md:${item.id}`,
      source_name: 'MangaDex',
      source_url: `https://mangadex.org/title/${item.id}`,
      title: primaryTitle,
      alt_titles: altTitles.slice(0, 25),
      media: 'manhwa',
      format: attr.originalLanguage === 'ko' ? 'Manhwa' : attr.originalLanguage === 'zh' ? 'Manhua' : 'Manga',
      country: (attr.originalLanguage || '').toUpperCase(),
      description: stripHtml(pickLocalizedValue(attr.description)),
      year: attr.year || null,
      release_status: releaseStatus,
      cover,
      genres,
      creator: creators.join(', '),
      publishers: '',
      total,
      external_rating: null,
      popularity: attr.originalLanguage === 'ko' ? 5000 : 2000
    };
  });
}

function mergeCandidate(existing, incoming) {
  const sources = new Set([...(existing.sources || [existing.source_name]), incoming.source_name].filter(Boolean));
  const mergedAlts = [...new Set([
    ...(existing.alt_titles || []),
    ...(incoming.alt_titles || []),
    incoming.title !== existing.title ? incoming.title : ''
  ].filter(Boolean))].slice(0, 25);

  return {
    ...existing,
    source_name: [...sources].join(' · '),
    sources: [...sources],
    cover: existing.cover || incoming.cover || '',
    description: (existing.description || '').length >= (incoming.description || '').length ? existing.description : incoming.description,
    year: existing.year || incoming.year || null,
    release_status: existing.release_status || incoming.release_status || '',
    creator: existing.creator || incoming.creator || '',
    publishers: existing.publishers || incoming.publishers || '',
    genres: [...new Set([...(existing.genres || []), ...(incoming.genres || [])])].slice(0, 20),
    alt_titles: mergedAlts,
    total: existing.total ?? incoming.total ?? null,
    external_rating: existing.external_rating ?? incoming.external_rating ?? null,
    popularity: Math.max(existing.popularity || 0, incoming.popularity || 0),
    country: existing.country || incoming.country || ''
  };
}

function scoreSearchMatch(item, queryNorm) {
  const titleNorm = normalizeTitleKey(item.title);
  const altNorms = (item.alt_titles || []).map(normalizeTitleKey);
  let score = 0;
  if (titleNorm === queryNorm) score += 1000;
  else if (altNorms.includes(queryNorm)) score += 900;
  else if (titleNorm.startsWith(queryNorm)) score += 650;
  else if (altNorms.some(a => a.startsWith(queryNorm))) score += 550;
  else if (titleNorm.includes(queryNorm)) score += 400;
  else if (altNorms.some(a => a.includes(queryNorm))) score += 320;
  if (item.cover) score += 40;
  if (item.description) score += 20;
  if (item.source_name?.includes('AniList')) score += 30;
  if (item.media === 'manhwa' && item.country === 'KR') score += 25;
  score += Math.min(80, Math.log10((item.popularity || 0) + 10) * 15);
  return score;
}

export async function searchMetadata(rawQuery, { mediaFilter = 'all' } = {}) {
  const query = String(rawQuery || '').trim();
  if (!query) return { results: [], sourcesUsed: [] };
  const queryNorm = normalizeTitleKey(query);
  const cacheKey = `aurelis:meta:v2:${mediaFilter}:${queryNorm}`;
  const cached = readCache(cacheKey, SEARCH_TTL_MS);
  if (cached) return cached;

  const settled = await Promise.allSettled([
    queryAniList(query, mediaFilter),
    queryJikan(query, mediaFilter),
    queryMangaDex(query, mediaFilter)
  ]);

  const rawItems = settled.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
  if (!rawItems.length && settled.every(r => r.status === 'rejected')) {
    throw new Error('Metadata providers are temporarily unavailable. You can add the title manually.');
  }

  const deduped = [];
  for (const item of rawItems) {
    if (mediaFilter !== 'all' && item.media !== mediaFilter) continue;
    const keys = [normalizeTitleKey(item.title), ...(item.alt_titles || []).map(normalizeTitleKey)].filter(Boolean);
    const matchIndex = deduped.findIndex(existing => {
      if (existing.media !== item.media) return false;
      const existingKeys = new Set([normalizeTitleKey(existing.title), ...(existing.alt_titles || []).map(normalizeTitleKey)]);
      if (!keys.some(k => existingKeys.has(k))) return false;
      if (existing.year && item.year && Math.abs(existing.year - item.year) > 2) return false;
      return true;
    });
    if (matchIndex >= 0) deduped[matchIndex] = mergeCandidate(deduped[matchIndex], item);
    else deduped.push({ ...item, sources: [item.source_name] });
  }

  deduped.sort((a, b) => scoreSearchMatch(b, queryNorm) - scoreSearchMatch(a, queryNorm));
  const results = deduped.slice(0, 24);
  const sourcesUsed = [...new Set(results.flatMap(r => r.sources || [r.source_name]).filter(Boolean))];
  const payload = { results, sourcesUsed };
  writeCache(cacheKey, payload);
  return payload;
}

export async function discoverCatalog(media, { genres = [], seedExternalId = '' } = {}) {
  const type = media === 'manhwa' ? 'MANGA' : 'ANIME';
  const genreList = genres.filter(Boolean).slice(0, 3).sort();
  const cacheKey = `aurelis:discover:v2:${type}:${genreList.join(',')}:${seedExternalId || 'none'}`;
  const cached = readCache(cacheKey, DISCOVER_TTL_MS);
  if (cached) return cached;

  const fields = `
    id siteUrl type format countryOfOrigin status
    title { romaji english native }
    synonyms description(asHtml: false)
    startDate { year } genres averageScore popularity
    coverImage { extraLarge large }
    studios(isMain: true) { nodes { name } }
    staff(perPage: 6, sort: RELEVANCE) { edges { role node { name { full } } } }
    chapters episodes
  `;

  const numericSeed = /^\d+$/.test(String(seedExternalId || '')) ? Number(seedExternalId) : null;
  const query = `query ($type: MediaType!, $genres: [String]${numericSeed ? ', $seedId: Int!' : ''}) {
    trending: Page(page: 1, perPage: 10) {
      media(type: $type, sort: TRENDING_DESC, isAdult: false) { ${fields} }
    }
    popular: Page(page: 1, perPage: 10) {
      media(type: $type, sort: POPULARITY_DESC, isAdult: false) { ${fields} }
    }
    topRated: Page(page: 1, perPage: 10) {
      media(type: $type, sort: SCORE_DESC, popularity_greater: 1500, isAdult: false) { ${fields} }
    }
    recent: Page(page: 1, perPage: 10) {
      media(type: $type, sort: START_DATE_DESC, status_in: [RELEASING, FINISHED], popularity_greater: 400, isAdult: false) { ${fields} }
    }
    hiddenGems: Page(page: 1, perPage: 10) {
      media(type: $type, sort: SCORE_DESC, averageScore_greater: 74, popularity_lesser: 35000, popularity_greater: 300, isAdult: false) { ${fields} }
    }
    matched: Page(page: 1, perPage: 12) {
      media(type: $type, genre_in: $genres, sort: SCORE_DESC, isAdult: false) { ${fields} }
    }
    ${numericSeed ? `seed: Media(id: $seedId, type: $type) {
      id title { english romaji }
      recommendations(page: 1, perPage: 8, sort: RATING_DESC) {
        nodes { mediaRecommendation { ${fields} } }
      }
    }` : ''}
  }`;

  const variables = { type, genres: genreList.length ? genreList : null };
  if (numericSeed) variables.seedId = numericSeed;

  const response = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables })
  });
  if (!response.ok) throw new Error('Recommendations are temporarily unavailable. Try again in a moment.');
  const payload = await response.json();
  const d = payload.data || {};
  const similarItems = (d.seed?.recommendations?.nodes || [])
    .map(n => n.mediaRecommendation)
    .filter(Boolean)
    .map(mapAniListMedia);

  const value = {
    trending: (d.trending?.media || []).map(mapAniListMedia),
    popular: (d.popular?.media || []).map(mapAniListMedia),
    topRated: (d.topRated?.media || []).map(mapAniListMedia),
    recent: (d.recent?.media || []).map(mapAniListMedia),
    hiddenGems: (d.hiddenGems?.media || []).map(mapAniListMedia),
    matched: (d.matched?.media || []).map(mapAniListMedia),
    similar: similarItems,
    similarToTitle: d.seed?.title?.english || d.seed?.title?.romaji || ''
  };
  writeCache(cacheKey, value);
  return value;
}
