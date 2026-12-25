// public/index.js: data loader for 3hrillgigs.html (same origin, no tokens)
(() => {
  const API = "/api/3hrillgigs";

  async function get(resource, params = {}) {
    const res = await fetch(`${API}?${new URLSearchParams({ r: resource, ...params })}`);
    const data = await res.json().catch(() => null);
    if (!res.ok || data === null) {
      throw new Error(data?.hint || data?.error || `HTTP ${res.status}`);
    }
    return data;
  }

  window.HrillGigs = {
    bootstrap: () => get("bootstrap"),        // { genres, festivals, artists, arenas }
    gigs: (city) => get("gigs", { city }),    // [] when the city has no rows
    status: () => get("status"),
  };
})();
