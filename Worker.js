// workers.js — 3hrill Gigs API (Cloudflare Worker + D1)
// Routes: GET /api/3hrillgigs?r=bootstrap
//         GET /api/3hrillgigs?r=gigs&city=London

const CORS = {
  'Access-Control-Allow-Origin': '*',          // tighten to https://3hrillmusic.3hrillmusic.workers.dev in prod
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];

function parseMedia(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; }
  catch { return []; }
}

async function bootstrap(env) {
  const [genresRes, festivalsRes, artistsRes, arenasRes] = await Promise.all([
    env.DB.prepare('SELECT id, name FROM genres ORDER BY id').all(),
    env.DB.prepare('SELECT * FROM festivals').all(),
    env.DB.prepare('SELECT * FROM artists').all(),
    env.DB.prepare('SELECT * FROM arenas').all(),
  ]);

  // Group festivals by genre id -> { electronic: [...], hiphop: [...] }
  const festivals = {};
  for (const f of festivalsRes.results) {
    const gid = f.genre_id || f.genre || 'other';
    if (!festivals[gid]) festivals[gid] = [];
    festivals[gid].push({
      name: f.name,
      date: f.date,
      loc: f.loc,
      cap: f.cap,
      hot: !!f.hot,
      desc: f.desc,
      site: f.site,
      yt: f.yt,
      tw: f.tw,
      ig: f.ig,
      media: parseMedia(f.media),
    });
  }

  return {
    genres: genresRes.results.map(g => ({ id: g.id, name: g.name })),
    festivals,
    artists: artistsRes.results.map(a => ({
      artist: a.artist,
      genre: a.genre,
      url: a.url,
      media: parseMedia(a.media),
    })),
    arenas: arenasRes.results.map(a => ({
      id: a.id,
      name: a.name,
      loc: a.loc,
      capacity: a.capacity,
      desc: a.desc,
      photo: a.photo,
      media: parseMedia(a.media),
      occupancy: a.occupancy,
      decibel: a.decibel,
      schedule: parseMedia(a.schedule),
    })),
  };
}

async function gigsForCity(env, city) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM gigs WHERE LOWER(city) = LOWER(?) ORDER BY month, day'
  ).bind(city).all();

  return results.map(g => ({
    id: g.id,
    day: String(g.day).padStart(2, '0'),
    month: g.month,
    mo: MONTHS[g.month] || '---',
    year: g.year || null,
    artist: g.artist,
    venue: g.venue,
    genre: g.genre,
    classification: g.classification || 'Tour',
    url: g.url,
    media: parseMedia(g.media),
    lat: g.lat,
    lon: g.lon,
  }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS });
    }

    if (url.pathname !== '/api/3hrillgigs') {
      return json({ error: 'Not found', path: url.pathname }, 404);
    }

    const r = url.searchParams.get('r');

    try {
      if (r === 'bootstrap') return json(await bootstrap(env));
      if (r === 'gigs') {
        const city = (url.searchParams.get('city') || '').trim();
        if (!city) return json({ error: 'Missing city' }, 400);
        return json(await gigsForCity(env, city));
      }
      return json({ error: 'Unknown r parameter', r }, 400);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  },
};
