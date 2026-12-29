// public/index.js: data loader for 3hrillgigs.html (no tokens)
(() => {
  // Absolute, so it also works when the page is opened from the main site
  const API = "https://3hrillgigs.3hrillmusic.workers.dev/api/3hrillgigs";

  async function get(resource, params = {}) {
    const res = await fetch(`${API}?${new URLSearchParams({ r: resource, ...params })}`);
    const data = await res.json().catch(() => null);
    if (!res.ok || data === null) {
      throw new Error(data?.hint || data?.error || `HTTP ${res.status}`);
    }
    return data;
  }

  window['3hrillgigs'] = {
    bootstrap: () => get("bootstrap"),        // { genres, festivals, artists, arenas }
    gigs: (city) => get("gigs", { city }),    // [] when the city has no rows
    status: () => get("status"),              // { ok, rows: { table: count } }
  };
})();
