// 3HRILL GIGS — Cloudflare Worker (D1 + static assets). API served at /api/3hrillgigs
//   GET /api/3hrillgigs?r=bootstrap            -> { genres, festivals{genre_id:[...]}, artists, arenas }
//   GET /api/3hrillgigs?r=festivals|artists|arenas|genres
//   GET /api/3hrillgigs?r=gigs&city=LONDON     -> [] when no rows (page then generates from artists+arenas)
// Every festival / artist / arena / gig carries: img (primary cover URL) and media[] (image|audio|video).
// Needs a D1 binding named DB and an assets binding named ASSETS (see wrangler.jsonc).

const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];

/** Only allow http(s) URLs and plain relative paths (blocks javascript:, data: etc). */
function safeUrl(u) {
  u = String(u == null ? '' : u).trim();
  if (!u) return null;
  if (/^https?:\/\//i.test(u)) return u;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return null;
  return u;
}

const all = async (db, sql, ...binds) => (await db.prepare(sql).bind(...binds).all()).results || [];

async function loadMedia(db) {
  const rows = await all(db,
    `SELECT id, entity_type, entity_id, kind, url, poster_url, title, is_primary
       FROM media WHERE is_active = 1
      ORDER BY entity_type, entity_id, is_primary DESC, sort_order, id`);
  const out = {};
  for (const r of rows) {
    const url = safeUrl(r.url);
    if (!url) continue;
    ((out[r.entity_type] ||= {})[String(r.entity_id)] ||= []).push({
      id: r.id, kind: r.kind, url, poster: safeUrl(r.poster_url),
      title: r.title, primary: !!r.is_primary,
    });
  }
  return out;
}

const mediaFor = (mm, type, id) => (mm[type] && mm[type][String(id)]) || [];
const coverOf = (media) => (media.find(m => m.kind === 'image') || {}).url || '';

const getGenres = (db) => all(db, 'SELECT id, name FROM genres ORDER BY sort_order, name');

async function getFestivals(db, mm) {
  const rows = await all(db, 'SELECT * FROM festivals WHERE is_active = 1 ORDER BY genre_id, sort_order, id');
  const out = {};
  for (const r of rows) {
    const media = mediaFor(mm, 'festival', r.id);
    (out[r.genre_id] ||= []).push({
      id: r.id, name: r.name, loc: r.location, date: r.date_label, cap: r.capacity,
      hot: !!r.is_hot, desc: r.description, img: coverOf(media), media,
      site: safeUrl(r.site_url), yt: safeUrl(r.youtube_url),
      socials: { tw: safeUrl(r.social_twitter), ig: safeUrl(r.social_instagram), yt: safeUrl(r.social_youtube) },
    });
  }
  return out;
}

async function getArtists(db, mm) {
  const rows = await all(db, 'SELECT id, name, genre, url FROM artists WHERE is_active = 1 ORDER BY id');
  return rows.map(r => {
    const media = mediaFor(mm, 'artist', r.id);
    return { id: r.id, artist: r.name, genre: r.genre, url: safeUrl(r.url), img: coverOf(media), media };
  });
}

async function getArenas(db, mm) {
  const rows = await all(db, 'SELECT * FROM arenas WHERE is_active = 1 ORDER BY sort_order, name');
  return rows.map(r => {
    const media = mediaFor(mm, 'arena', r.id);
    return {
      id: r.id, name: r.name, loc: r.location, cap: r.capacity,
      occupancy: Number(r.occupancy), decibels: Number(r.decibels),
      desc: r.description, img: coverOf(media), media, layoutSeed: Number(r.layout_seed),
    };
  });
}

async function getGigs(db, city, mm) {
  const rows = await all(db,
    `SELECT g.id, g.artist_id, g.event_date, g.venue, g.classification, g.lat, g.lon,
            a.name AS artist, a.genre, a.url
       FROM gigs g JOIN artists a ON a.id = g.artist_id
      WHERE g.city = ? AND g.event_date >= date('now')
      ORDER BY g.event_date`,
    city.trim().toUpperCase());
  return rows.map(r => {
    const [y, m, d] = String(r.event_date).slice(0, 10).split('-').map(Number);
    const media = [...mediaFor(mm, 'gig', r.id), ...mediaFor(mm, 'artist', r.artist_id)];
    return {
      id: 'db-' + r.id, day: String(d).padStart(2, '0'), month: m - 1, year: y, mo: MONTHS[m - 1],
      artist: r.artist, venue: r.venue, genre: r.genre, classification: r.classification, url: safeUrl(r.url),
      lat: Number(r.lat), lon: Number(r.lon), img: coverOf(media), media,
    };
  });
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': status === 200 ? 'public, max-age=60' : 'no-store',
  },
});

async function handleApi(request, env) {
  const q = new URL(request.url).searchParams;
  const r = q.get('r') || 'bootstrap';
  try {
    const db = env.DB;
    if (!db) throw new Error('D1 binding "DB" is missing');
    const mm = await loadMedia(db);
    switch (r) {
      case 'bootstrap':
        return json({
          genres: await getGenres(db), festivals: await getFestivals(db, mm),
          artists: await getArtists(db, mm), arenas: await getArenas(db, mm),
        });
      case 'genres':    return json(await getGenres(db));
      case 'festivals': return json(await getFestivals(db, mm));
      case 'artists':   return json(await getArtists(db, mm));
      case 'arenas':    return json(await getArenas(db, mm));
      case 'gigs': {
        const city = q.get('city') || '';
        return json(city ? await getGigs(db, city, mm) : []);
      }
      default: return json({ error: 'Unknown resource' }, 404);
    }
  } catch (e) {
    const msg = String((e && e.message) || '');
    console.error('[3hrill api]', msg);
    const hint = /binding/i.test(msg) ? 'The D1 binding named DB is not attached to this project'
               : /no such table/i.test(msg) ? 'Tables are missing: run schema.sql then seed.sql in the D1 console'
               : undefined;
    return json({ error: 'Database unavailable', hint }, 500);
  }
}


// GET /api/3hrillgigs?r=status — plain-English health check (worker, binding, tables). Safe to keep or delete.
async function status(env) {
  const out = { worker: 'running', binding_DB: !!env.DB, binding_ASSETS: !!env.ASSETS };
  if (!env.DB) {
    out.next = 'The D1 binding named DB is not attached. In wrangler.jsonc set d1_databases to {"binding":"DB","database_name":"db1","database_id":"<real id of db1>"}, commit, and wait for the redeploy.';
  } else {
    try {
      const t = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all();
      out.tables = (t.results || []).map(r => r.name);
      if (!out.tables.includes('festivals')) {
        out.next = 'Connected to a database with no 3HRILL tables. Either 3hrill-all.sql was not run in this database, or database_id points at a different database.';
      } else {
        const c = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM festivals) AS festivals, (SELECT COUNT(*) FROM artists) AS artists, (SELECT COUNT(*) FROM arenas) AS arenas, (SELECT COUNT(*) FROM media) AS media').first();
        out.counts = c;
        out.next = c.festivals > 0 ? 'Everything is connected. Open /api/3hrillgigs?r=bootstrap.' : 'Tables exist but are empty. Run the INSERT part of 3hrill-all.sql again.';
      }
    } catch (e) {
      out.database_error = String((e && e.message) || e);
      out.next = 'The binding exists but the query failed. Check database_id is the id of db1 and that db1 is in this Cloudflare account.';
    }
  }
  return new Response(JSON.stringify(out, null, 2), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

// Sites allowed to read this API from the browser
const ORIGINS = ['https://3hrillmusic.com', 'https://www.3hrillmusic.com'];

function withCors(res, request) {
  const origin = request.headers.get('Origin');
  const out = new Response(res.body, res);
  out.headers.set('Vary', 'Origin');
  if (ORIGINS.includes(origin)) out.headers.set('Access-Control-Allow-Origin', origin);
  return out;
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/3hrillgigs') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
      const isStatus = new URL(request.url).searchParams.get('r') === 'status';
      return withCors(await (isStatus ? status(env) : handleApi(request, env)), request);
    }
    return env.ASSETS.fetch(request);   // the page, images and media in public/
  },
};
