// worker.js — 3hrill Gigs API (Cloudflare Worker + D1)
// Routes: GET /api/3hrillgigs?r=bootstrap
//         GET /api/3hrillgigs?r=gigs&city=London
//         GET /api/3hrillgigs?r=status

const CORS = {
  'Access-Control-Allow-Origin': '*', // public, read-only data
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

function parseList(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; }
  catch { return []; }
}

async function bootstrap(env) {
  const [genres, festivalRows, artists, arenas] = (await Promise.all([
    env.DB.prepare('SELECT id, name FROM genres ORDER BY id').all(),
    env.DB.prepare('SELECT * FROM festivals').all(),
    env.DB.prepare('SELECT * FROM artists').all(),
    env.DB.prepare('SELECT * FROM arenas').all(),
  ])).map(res => res.results);

  // Group festivals by genre id
  const festivals = {};
  for (const f of festivalRows) {
    const gid = f.genre_id || f.genre || 'other';
    (festivals[gid] ||= []).push({
      name: f.name, date: f.date, loc: f.loc, cap: f.cap,
      hot: !!f.hot, desc: f.desc, img: f.img, site: f.site, yt: f.yt,
      socials: { tw: f.tw, ig: f.ig },
      media: parseList(f.media),
    });
  }

  return {
    genres,
    festivals,
    artists: artists.map(a => ({
      artist: a.artist, genre: a.genre || '', url: a.url, media: parseList(a.media),
    })),
    // Key names must match what 3hrillgigs.html reads
    arenas: arenas.map((a, i) => ({
      id: String(a.id),
      name: a.name,
      loc: a.loc || '',
      desc: a.desc,
      cap: a.cap ?? a.capacity ?? '--',
      img: a.img ?? a.photo ?? '',
      occupancy: a.occupancy ?? 0,
      decibels: a.decibels ?? a.decibel ?? 0,
      layoutSeed: Number(a.layout_seed ?? i + 1),
      media: parseList(a.media),
    })),
  };
}

async function status(env) {
  const tables = ['genres', 'festivals', 'artists', 'arenas', 'gigs'];
  const counts = await Promise.all(
    tables.map(t => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).all())
  );
  return { ok: true, rows: Object.fromEntries(tables.map((t, i) => [t, counts[i].results[0].n])) };
}

async function gigsForCity(env, city) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM gigs WHERE LOWER(city) = LOWER(?) ORDER BY month, day'
  ).bind(city).all();

  return results.map(g => ({
    id: String(g.id),
    day: String(g.day).padStart(2, '0'),
    month: g.month, // 0 = January
    mo: MONTHS[g.month] || '---',
    year: g.year || null,
    artist: g.artist,
    venue: g.venue || '',
    genre: g.genre || '',
    classification: g.classification || 'Tour',
    url: g.url,
    media: parseList(g.media),
    lat: Number(g.lat),
    lon: Number(g.lon),
  }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname !== '/api/3hrillgigs') {
      // Serve the site's files if an ASSETS binding exists
      return env.ASSETS ? env.ASSETS.fetch(request) : json({ error: 'Not found' }, 404);
    }
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    if (!env.DB) return json({ error: 'D1 binding "DB" is not configured' }, 500);

    const r = url.searchParams.get('r');
    try {
      if (r === 'bootstrap') return json(await bootstrap(env));
      if (r === 'status') return json(await status(env));
      if (r === 'gigs') {
        const city = (url.searchParams.get('city') || '').trim();
        if (!city) return json({ error: 'Missing city' }, 400);
        return json(await gigsForCity(env, city));
      }
      return json({ error: 'Unknown r parameter' }, 400);
    } catch (e) {
      console.error(e);
      const hint = /no such (table|column)/.test(e.message)
        ? 'Database schema does not match: ' + e.message : undefined;
      return json({ error: 'D1 query failed: ' + e.message, hint }, 500);
    }
  },
};
