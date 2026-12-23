/* 3HRILL GIGS — data client.
   The browser never touches the database. It asks the Worker at /api/3hrillgigs,
   and the Worker reads D1. This file does the asking, retries once on a failure,
   and turns every failure into a plain-English reason for the on-page banner. */
(function (global) {
  'use strict';

  var ENDPOINT = '/api/3hrillgigs';

  function fail(message, retryable, status) {
    var e = new Error(message);
    e.retryable = !!retryable;
    e.status = status || 0;
    return e;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function once(params, timeout) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, timeout);
    var res;
    try {
      res = await fetch(ENDPOINT + '?' + new URLSearchParams(params), {
        signal: ctl.signal,
        headers: { Accept: 'application/json' }
      });
    } catch (e) {
      throw fail(e && e.name === 'AbortError'
        ? 'The API did not answer within ' + (timeout / 1000) + ' seconds'
        : 'Could not reach ' + ENDPOINT + ' (network error, or this page is not served from the same address as the Worker)', true);
    } finally {
      clearTimeout(timer);
    }

    var type = res.headers.get('content-type') || '';
    var text = await res.text();
    var data = null;
    if (/json/i.test(type)) { try { data = JSON.parse(text); } catch (e) { data = null; } }

    if (data === null) {
      if (/html/i.test(type) || /^\s*</.test(text)) {
        throw fail(ENDPOINT + ' returned a web page instead of data (HTTP ' + res.status + '). The Worker code is not running at that address: check that worker.js is deployed and run_worker_first is ["/api/*"] in wrangler.jsonc', false, res.status);
      }
      throw fail('The API answered with HTTP ' + res.status + ' and no data', res.status >= 500, res.status);
    }
    if (!res.ok || (data && data.error)) {
      var why = (data && data.error) ? data.error : 'HTTP ' + res.status;
      if (data && data.hint) why += ': ' + data.hint;
      throw fail(why, res.status >= 500, res.status);
    }
    return data;
  }

  async function get(params, opts) {
    opts = opts || {};
    var attempts = (opts.retries == null ? 1 : opts.retries) + 1;
    var last;
    for (var i = 0; i < attempts; i++) {
      try { return await once(params, opts.timeout || 10000); }
      catch (e) {
        last = e;
        if (!e.retryable || i === attempts - 1) break;
        await sleep(500 * (i + 1));
      }
    }
    throw last;
  }

  global.GigsDB = {
    endpoint: ENDPOINT,
    get: get,
    bootstrap: function () { return get({ r: 'bootstrap' }); },
    gigs: function (city) { return get({ r: 'gigs', city: city }, { retries: 0 }); }
  };
})(window);
