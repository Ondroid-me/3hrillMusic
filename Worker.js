# worker.py: 3hrill Gigs API (Cloudflare Python Worker + D1)
# GET /api/3hrillgigs?r=bootstrap | status | gigs&city=London
import json
from urllib.parse import urlparse, parse_qs

from js import JSON
from workers import Response, WorkerEntrypoint

CORS = {
    "Access-Control-Allow-Origin": "*",  # public, read-only data
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
}
MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN",
          "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
TABLES = ["genres", "festivals", "artists", "arenas", "gigs"]


def reply(data, status=200):
    return Response.json(data, status=status, headers=CORS)


def parse_list(value):
    try:
        parsed = json.loads(value) if value else []
    except (TypeError, ValueError):
        return []
    return parsed if isinstance(parsed, list) else []


def pick(row, *keys, default=None):
    """First value among keys that is not NULL."""
    return next((row[k] for k in keys if row.get(k) is not None), default)


async def query(db, sql, *args):
    statement = db.prepare(sql)
    if args:
        statement = statement.bind(*args)
    result = await statement.all()
    # Round trip through JSON so SQL NULL becomes None
    return json.loads(JSON.stringify(result.results))


async def bootstrap(db):
    genres = await query(db, "SELECT id, name FROM genres ORDER BY id")
    festivals = {}
    for f in await query(db, "SELECT * FROM festivals"):
        group = f.get("genre_id") or f.get("genre") or "other"
        item = {k: f.get(k) for k in
                ("name", "date", "loc", "cap", "desc", "img", "site", "yt")}
        item["hot"] = bool(f.get("hot"))
        item["socials"] = {"tw": f.get("tw"), "ig": f.get("ig")}
        item["media"] = parse_list(f.get("media"))
        festivals.setdefault(group, []).append(item)

    artists = [{
        "artist": a.get("artist"),
        "genre": a.get("genre") or "",
        "url": a.get("url"),
        "media": parse_list(a.get("media")),
    } for a in await query(db, "SELECT * FROM artists")]

    arenas = [{
        "id": str(a.get("id")),
        "name": a.get("name"),
        "loc": a.get("loc") or "",
        "desc": a.get("desc"),
        "cap": pick(a, "cap", "capacity", default="--"),
        "img": pick(a, "img", "photo", default=""),
        "occupancy": pick(a, "occupancy", default=0),
        "decibels": pick(a, "decibels", "decibel", default=0),
        "layoutSeed": int(pick(a, "layout_seed", default=i)),
        "media": parse_list(a.get("media")),
    } for i, a in enumerate(await query(db, "SELECT * FROM arenas"), 1)]

    return {"genres": genres, "festivals": festivals,
            "artists": artists, "arenas": arenas}


async def gigs_for_city(db, city):
    rows = await query(
        db,
        "SELECT * FROM gigs WHERE LOWER(city) = LOWER(?) ORDER BY month, day",
        city,
    )
    gigs = []
    for g in rows:
        month = g.get("month")  # 0 = January
        valid = isinstance(month, int) and 0 <= month < 12
        gigs.append({
            "id": str(g.get("id")),
            "day": str(g.get("day")).zfill(2),
            "month": month,
            "mo": MONTHS[month] if valid else "---",
            "year": g.get("year"),
            "artist": g.get("artist"),
            "venue": g.get("venue") or "",
            "genre": g.get("genre") or "",
            "classification": g.get("classification") or "Tour",
            "url": g.get("url"),
            "media": parse_list(g.get("media")),
            "lat": float(g.get("lat") or 0),
            "lon": float(g.get("lon") or 0),
        })
    return gigs


async def status(db):
    rows = {}
    for table in TABLES:
        rows[table] = (await query(db, f"SELECT COUNT(*) AS n FROM {table}"))[0]["n"]
    return {"ok": True, "rows": rows}


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        url = urlparse(request.url)
        if url.path != "/api/3hrillgigs":
            return reply({"error": "Not found"}, 404)
        if request.method == "OPTIONS":
            return Response(None, headers=CORS)
        if request.method != "GET":
            return reply({"error": "Method not allowed"}, 405)

        db = getattr(self.env, "DB", None)
        if db is None:
            return reply({"error": 'D1 binding "DB" is not configured'}, 500)

        params = parse_qs(url.query)
        r = params.get("r", [""])[0]
        try:
            if r == "bootstrap":
                return reply(await bootstrap(db))
            if r == "status":
                return reply(await status(db))
            if r == "gigs":
                city = params.get("city", [""])[0].strip()
                if not city:
                    return reply({"error": "Missing city"}, 400)
                return reply(await gigs_for_city(db, city))
            return reply({"error": "Unknown r parameter"}, 400)
        except Exception as e:
            message = str(e)
            body = {"error": "D1 query failed: " + message}
            if "no such table" in message or "no such column" in message:
                body["hint"] = "Database schema does not match: " + message
            return reply(body, 500)
