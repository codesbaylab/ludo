// The only place with deployment-specific addresses. Changing domain/host = edit this file.
window.LUDO_CONFIG = {
  // Colyseus game server + crypto API (wss:// for WebSocket; https:// is derived from it where needed).
  SERVER_URL: 'wss://ludo-x96u.onrender.com',
};

// ?server= override, for local dev only. Pages send the player's login token to this server, so an
// override is honoured only when the page itself runs on this computer AND it points at a local server.
// On the live site a crafted ?server= link is ignored (it used to hand the token to any server).
window.LUDO_CONFIG.serverUrl = function serverUrl() {
  const isLocal = (h) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  const raw = new URLSearchParams(location.search).get('server');
  if (raw && isLocal(location.hostname)) {
    try {
      const u = new URL(raw);
      if (/^(wss?|https?):$/.test(u.protocol) && isLocal(u.hostname)) return raw;
    } catch (_) { /* not a URL: ignore */ }
  }
  return window.LUDO_CONFIG.SERVER_URL;
};

// HTML-escape any text that came from another player (names) before it goes into innerHTML.
window.escHtml = function escHtml(v) {
  return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
};
