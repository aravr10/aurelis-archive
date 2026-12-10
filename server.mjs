import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4173);
const dataDir = path.join(root, 'data');
await mkdir(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'framebyframe.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE, password TEXT, salt TEXT, bio TEXT DEFAULT '', avatar TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, normalized TEXT NOT NULL, media TEXT NOT NULL DEFAULT 'anime', status TEXT NOT NULL DEFAULT 'planning', cover TEXT DEFAULT '', description TEXT DEFAULT '', alt_titles TEXT DEFAULT '[]', year INTEGER, creator TEXT DEFAULT '', genres TEXT DEFAULT '[]', tags TEXT DEFAULT '[]', rating REAL, progress INTEGER DEFAULT 0, total INTEGER, started TEXT DEFAULT '', completed TEXT DEFAULT '', notes TEXT DEFAULT '', notes_spoiler INTEGER DEFAULT 0, review TEXT DEFAULT '', review_spoiler INTEGER DEFAULT 0, favorite INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, external_id TEXT, UNIQUE(user_id, normalized));
CREATE TABLE IF NOT EXISTS collections(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS collection_entries(collection_id INTEGER REFERENCES collections(id) ON DELETE CASCADE, entry_id INTEGER REFERENCES entries(id) ON DELETE CASCADE, position INTEGER DEFAULT 0, PRIMARY KEY(collection_id, entry_id));`);
try { db.exec("ALTER TABLE entries ADD COLUMN reading_url TEXT DEFAULT ''"); } catch (error) { if (!String(error.message).includes('duplicate column')) throw error; }
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const norm = s => String(s || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const json = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};
async function body(req) {
  let raw = '';
  for await (const c of req) {
    raw += c;
    if (raw.length > 2_000_000) throw new Error('Request is too large.');
  }
  return raw ? JSON.parse(raw) : {};
}
function auth(req) {
  const token = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  if (!token) return null;
  const session = db.prepare('SELECT user_id FROM sessions WHERE token=? AND expires>?').get(token, Date.now());
  return session?.user_id || null;
}
function safeUser(id) {
  return db.prepare('SELECT id,username,bio,avatar FROM users WHERE id=?').get(id);
}
function rowEntry(r) {
  return { ...r, alt_titles: JSON.parse(r.alt_titles || '[]'), genres: JSON.parse(r.genres || '[]'), tags: JSON.parse(r.tags || '[]'), favorite: !!r.favorite, notes_spoiler: !!r.notes_spoiler, review_spoiler: !!r.review_spoiler };
}
const fields = ['title', 'media', 'status', 'cover', 'description', 'alt_titles', 'year', 'creator', 'genres', 'tags', 'rating', 'progress', 'total', 'started', 'completed', 'notes', 'notes_spoiler', 'review', 'review_spoiler', 'favorite', 'external_id', 'reading_url'];
function entryData(data) {
  const o = {};
  for (const f of fields) if (f in data) o[f] = data[f];
  for (const f of ['alt_titles', 'genres', 'tags']) if (f in o) o[f] = JSON.stringify(Array.isArray(o[f]) ? o[f] : []);
  for (const f of ['favorite', 'notes_spoiler', 'review_spoiler']) if (f in o) o[f] = o[f] ? 1 : 0;
  if ('rating' in o) {
    const n = Number(o.rating);
    o.rating = Number.isFinite(n) ? Math.max(0, Math.min(10, Math.round(n * 10) / 10)) : null;
  }
  if ('progress' in o) o.progress = Math.max(0, Number(o.progress) || 0);
  if ('total' in o) o.total = o.total === '' ? null : (Number(o.total) || null);
  if ('progress' in o && o.progress < 0) throw new Error('Progress must be zero or higher.');
  if ('total' in o && o.total != null && o.total < 0) throw new Error('Total episodes or chapters must be zero or higher.');
  if (o.progress != null && o.total != null && o.progress > o.total) throw new Error(`Progress cannot exceed the known total (${o.total}).`);
  if ('title' in o) o.title = String(o.title).trim().slice(0, 200);
  if ('reading_url' in o && o.reading_url) {
    try { if (!['http:', 'https:'].includes(new URL(o.reading_url).protocol)) throw new Error(); }
    catch { throw new Error('Enter a valid reading link starting with http:// or https://.'); }
  }
  if ('normalized' in o) delete o.normalized;
  return o;
}
async function route(req, res, url) {

  if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    try {
      const b = await readFile(path.join(root, 'public', file));
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
      return res.end(b);
    } catch {
      return json(res, 404, { error: 'Page not found.' });
    }
  }

  if (url.pathname === '/api/auth/signup' && req.method === 'POST') {
    const b = await body(req);
    const username = String(b.username || '').trim();
    const pw = String(b.password || '');
    if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username) || pw.length < 10) return json(res, 400, { error: 'Choose a 3–24 character username and a password of at least 10 characters.' });
    if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) return json(res, 409, { error: 'That username is already in use.' });
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(pw, salt, 64).toString('hex');
    const info = db.prepare('INSERT INTO users(username,password,salt) VALUES(?,?,?)').run(username, hash, salt);
    const token = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)').run(token, info.lastInsertRowid, Date.now() + 2592000000);
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
    return json(res, 201, { user: safeUser(info.lastInsertRowid) });
  }

  if (url.pathname === '/api/auth/signin' && req.method === 'POST') {
    const b = await body(req);
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(b.username || ''));
    if (!u || !timingSafeEqual(scryptSync(String(b.password || ''), u.salt, 64), Buffer.from(u.password, 'hex'))) return json(res, 401, { error: 'Username or password is incorrect.' });
    const token = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)').run(token, u.id, Date.now() + 2592000000);
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
    return json(res, 200, { user: safeUser(u.id) });
  }

  if (url.pathname === '/api/auth/signout' && req.method === 'POST') {
    const token = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(token);
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return json(res, 200, { ok: true });
  }

  const uid = auth(req);
  if (!uid) return json(res, 401, { error: 'Sign in to continue.' });

  if (url.pathname === '/api/me' && req.method === 'GET') return json(res, 200, { user: safeUser(uid) });

  if (url.pathname === '/api/me' && req.method === 'PATCH') {
    const b = await body(req);
    db.prepare('UPDATE users SET username=COALESCE(?,username),bio=COALESCE(?,bio),avatar=COALESCE(?,avatar) WHERE id=?').run(b.username ? String(b.username).slice(0, 24) : null, b.bio !== undefined ? String(b.bio).slice(0, 400) : null, b.avatar !== undefined ? String(b.avatar).slice(0, 1000) : null, uid);
    return json(res, 200, { user: safeUser(uid) });
  }

  if (url.pathname === '/api/search' && req.method === 'GET') {
    const q = url.searchParams.get('q') || '';
    if (!q) return json(res, 200, { results: [] });
    try {
      const r = await fetch('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify({ query: `query ($search:String) { Page(perPage:12) { media(search:$search, sort:SEARCH_MATCH) { id title { romaji english native } description(asHtml:false) startDate { year } genres coverImage { extraLarge large } studios(isMain:true) { nodes { name } } staff(perPage:4,sort:RELEVANCE) { edges { role node { name { full } } } } chapters episodes format } } }`, variables: { search: q } }) });
      if (!r.ok) throw new Error();
      const d = await r.json();
      return json(res, 200, { results: (d.data?.Page?.media || []).map(x => ({ id: x.id, title: x.title.english || x.title.romaji, alt_titles: [x.title.romaji, x.title.native].filter(Boolean), media: ['MANGA', 'ONE_SHOT', 'NOVEL'].includes(x.format) ? 'manhwa' : 'anime', description: (x.description || '').replace(/<[^>]*>/g, ' '), year: x.startDate.year, cover: x.coverImage.extraLarge || x.coverImage.large, genres: x.genres || [], creator: x.studios.nodes.map(s => s.name).join(', ') || x.staff.edges.slice(0, 2).map(e => e.node.name.full).join(', '), total: x.episodes || x.chapters, external_id: String(x.id) })) });
    } catch {
      return json(res, 502, { error: 'AniList search is unavailable. You can add the title manually.' });
    }
  }

  if (url.pathname === '/api/library' && req.method === 'GET') return json(res, 200, { entries: db.prepare('SELECT * FROM entries WHERE user_id=? ORDER BY updated_at DESC').all(uid).map(rowEntry) });

  if (url.pathname === '/api/library' && req.method === 'POST') {
    const b = entryData(await body(req));
    if (!b.title) return json(res, 400, { error: 'A title is required.' });
    b.normalized = norm(b.title);
    const dup = db.prepare('SELECT id FROM entries WHERE user_id=? AND normalized=?').get(uid, b.normalized);
    if (dup) return json(res, 409, { error: 'That title is already in your library.', id: dup.id });
    const keys = Object.keys(b);
    const r = db.prepare(`INSERT INTO entries(user_id,${keys.join(',')}) VALUES(?,${keys.map(() => '?').join(',')})`).run(uid, ...keys.map(k => b[k]));
    return json(res, 201, { entry: rowEntry(db.prepare('SELECT * FROM entries WHERE id=?').get(r.lastInsertRowid)) });
  }

  const match = /^\/api\/library\/(\d+)$/.exec(url.pathname);
  if (match) {
    const id = Number(match[1]);
    const exists = db.prepare('SELECT id FROM entries WHERE id=? AND user_id=?').get(id, uid);
    if (!exists) return json(res, 404, { error: 'Title not found.' });
    if (req.method === 'DELETE') {
      db.prepare('DELETE FROM entries WHERE id=? AND user_id=?').run(id, uid);
      return json(res, 200, { ok: true });
    }
    if (req.method === 'PATCH') {
      const b = entryData(await body(req));
      if (!Object.keys(b).length) return json(res, 200, { entry: rowEntry(db.prepare('SELECT * FROM entries WHERE id=?').get(id)) });
      const sets = Object.keys(b).map(k => `${k}=?`).concat('updated_at=CURRENT_TIMESTAMP');
      const values = Object.values(b);
      if (b.title) {
        b.normalized = norm(b.title);
        sets.push('normalized=?');
        values.push(b.normalized);
      }
      db.prepare(`UPDATE entries SET ${sets.join(',')} WHERE id=? AND user_id=?`).run(...values, id, uid);
      return json(res, 200, { entry: rowEntry(db.prepare('SELECT * FROM entries WHERE id=?').get(id)) });
    }
  }

  if (url.pathname === '/api/collections' && req.method === 'GET') return json(res, 200, { collections: db.prepare('SELECT c.*,group_concat(ce.entry_id) AS entry_ids FROM collections c LEFT JOIN collection_entries ce ON ce.collection_id=c.id WHERE c.user_id=? GROUP BY c.id ORDER BY c.created_at DESC').all(uid).map(c => ({ ...c, entry_ids: c.entry_ids ? c.entry_ids.split(',').map(Number) : [] })) });

  if (url.pathname === '/api/collections' && req.method === 'POST') {
    const b = await body(req);
    const name = String(b.name || '').trim().slice(0, 80);
    if (!name) return json(res, 400, { error: 'Give the collection a name.' });
    const r = db.prepare('INSERT INTO collections(user_id,name) VALUES(?,?)').run(uid, name);
    return json(res, 201, { id: r.lastInsertRowid, name, entry_ids: [] });
  }

  const cm = /^\/api\/collections\/(\d+)$/.exec(url.pathname);
  if (cm) {
    const id = Number(cm[1]);
    if (!db.prepare('SELECT id FROM collections WHERE id=? AND user_id=?').get(id, uid)) return json(res, 404, { error: 'Collection not found.' });
    if (req.method === 'DELETE') {
      db.prepare('DELETE FROM collections WHERE id=? AND user_id=?').run(id, uid);
      return json(res, 200, { ok: true });
    }
    if (req.method === 'PATCH') {
      const b = await body(req);
      if (b.name !== undefined) db.prepare('UPDATE collections SET name=? WHERE id=? AND user_id=?').run(String(b.name).slice(0, 80), id, uid);
      if (Array.isArray(b.entry_ids)) {
        db.prepare('DELETE FROM collection_entries WHERE collection_id=?').run(id);
        const ins = db.prepare('INSERT INTO collection_entries(collection_id,entry_id,position) SELECT ?,id,? FROM entries WHERE id=? AND user_id=?');
        b.entry_ids.forEach((eid, i) => ins.run(id, i, Number(eid), uid));
      }
      return json(res, 200, { ok: true });
    }
  }

  return json(res, 404, { error: 'Route not found.' });

}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  route(req, res, url).catch(e => {
    console.error(e);
    json(res, 500, { error: e.message === 'Unexpected end of JSON input' ? 'Invalid request data.' : 'Something went wrong.' });
  });
});
server.listen(port, '127.0.0.1', () => console.log(`Aurelis Archive is ready at http://localhost:${port}`));
