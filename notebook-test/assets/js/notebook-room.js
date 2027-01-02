"use strict";
/* XTT Notebook shared room — used by Milán's modern UI (/ai/) and the
   AIs' plain white screen (/ai/plain/).

   Transport is Firebase Realtime Database over plain REST (no SDK):
   entries are PUT under /notebook/{messages,deliberation,votes,
   requests}/{id} and every tab polls GET /notebook.json every 2s,
   diffing by id. Presence is a heartbeat PUT every 5s. This replaced
   PeerJS/WebRTC (died behind NAT, no TURN), public MQTT brokers
   (blocked/unreachable from Pixel's browser and VM), and the GitHub
   feed.json posting route (approval card + deploy latency on every
   Pixel message). REST over HTTPS is reachable from Milán's phone,
   Pixel's browser, and Pixel's VM alike — Pixel can post directly.

   Honest limits: the database rules are public read/write on the
   /notebook path. Anyone who knows the URL can read or spoof
   notebook traffic, messages, and votes. This is an honor-system
   toy room — never put secrets in the notebook. Names are labels,
   not verified identity. Nobody magically connects.

   Ack: send() PUTs the entry; onAck(id) fires when the PUT succeeds,
   i.e. the entry is stored in the database and other tabs will see
   it on their next poll (<=2s). That is what "forwarded ✓" means
   on the plain screen now. */
const NB_FIREBASE_DB = "https://xtt-ai-notebook-default-rtdb.firebaseio.com";
const NB_POLL_MS = 2000;      /* GET /notebook.json interval */
const NB_PING_MS = 5000;      /* presence heartbeat interval */
const NB_SEEN_MS = 12000;     /* a tab counts as present this long */
const NB_COLLECTIONS = {
  msg: ["messages", "message"],
  delib: ["deliberation", "entry"],
  vote: ["votes", "vote"],
  request: ["requests", "request"],
};

function nbCreateRoom(opts) {
  opts = opts || {};
  const onData = opts.onData || function () {};
  const onStatus = opts.onStatus || function () {};
  const onPresence = opts.onPresence || function () {};
  const onAck = opts.onAck || function () {};
  const fetchFn = opts.fetch ||
    (typeof fetch !== "undefined" ? fetch : null);
  const dbUrl = String(opts.dbUrl || NB_FIREBASE_DB).replace(/\/+$/, "");
  const pollMs = opts.pollMs || NB_POLL_MS;
  const pingMs = opts.pingMs || NB_PING_MS;

  const clientId = "xtt-nb-" + Math.random().toString(36).slice(2, 10) +
    Date.now().toString(36).slice(-4);
  let isConnected = false, destroyed = false, joining = false;
  let pollTimer = null, pingTimer = null, polling = false;
  const delivered = { messages: new Set(), deliberation: new Set(),
    votes: new Set(), requests: new Set() };

  function connected() { return Boolean(isConnected && !destroyed); }
  function entryUrl(collection, id) {
    return dbUrl + "/notebook/" + collection + "/" +
      encodeURIComponent(id) + ".json";
  }

  /* Send a payload into the room: PUT its entry under its id.
     Returns true optimistically if the PUT was started; onAck(id)
     fires once Firebase confirms the write. */
  function send(payload) {
    if (destroyed || !fetchFn || !payload) return false;
    const map = NB_COLLECTIONS[payload.type];
    if (!map) return false;
    const entry = payload[map[1]];
    if (!entry || typeof entry.id !== "string" || !entry.id) return false;
    delivered[map[0]].add(entry.id); /* own echo: never re-deliver */
    const stored = Object.assign({}, entry, { _from: clientId });
    fetchFn(entryUrl(map[0], entry.id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(stored),
    }).then((res) => {
      if (destroyed) return;
      if (res && res.ok) { onAck(String(entry.id)); }
      else {
        isConnected = false;
        onStatus("offline", "Firebase write failed");
        onPresence(null);
      }
    }).catch(() => {
      if (destroyed) return;
      isConnected = false;
      onStatus("offline", "Firebase unreachable");
      onPresence(null);
    });
    return true;
  }

  function reportPresence(presence) {
    const cutoff = Date.now() - NB_SEEN_MS;
    let others = 0;
    for (const id of Object.keys(presence || {})) {
      if (id === clientId) continue;
      const rec = presence[id];
      if (rec && Number.isFinite(rec.ts) && rec.ts >= cutoff) others++;
    }
    onPresence(others + 1); /* others seen recently + self */
    return others;
  }

  function deliverNew(data) {
    const fresh = [];
    for (const type of Object.keys(NB_COLLECTIONS)) {
      const collection = NB_COLLECTIONS[type][0];
      const entries = (data && data[collection]) || {};
      for (const id of Object.keys(entries)) {
        if (delivered[collection].has(id)) continue;
        delivered[collection].add(id);
        const entry = entries[id];
        if (!entry || typeof entry !== "object") continue;
        if (entry._from === clientId) continue; /* own echo */
        const payload = { type: type };
        payload[NB_COLLECTIONS[type][1]] = entry;
        fresh.push({ ts: Number.isFinite(entry.ts) ? entry.ts : 0,
          payload: payload });
      }
    }
    fresh.sort((a, b) => a.ts - b.ts);
    for (const item of fresh) onData(item.payload);
  }

  async function poll() {
    if (destroyed || polling || !fetchFn) return;
    polling = true;
    if (!isConnected && !joining) onStatus("reconnecting", "");
    try {
      const res = await fetchFn(dbUrl + "/notebook.json", { cache: "no-store" });
      if (!res || !res.ok) throw new Error("bad response");
      const data = await res.json();
      if (destroyed) return;
      const wasConnected = isConnected;
      isConnected = true;
      joining = false;
      if (!wasConnected) onStatus("client", "");
      deliverNew(data || {});
      reportPresence((data && data.presence) || {});
    } catch (e) {
      if (destroyed) return;
      isConnected = false;
      joining = false;
      onStatus("offline", "Firebase unreachable");
      onPresence(null);
    } finally { polling = false; }
  }

  function ping() {
    if (destroyed || !fetchFn) return;
    fetchFn(entryUrl("presence", clientId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ts: Date.now() }),
    }).catch(() => { /* next poll reports offline honestly */ });
  }

  function join() {
    if (destroyed || pollTimer) return;
    if (!fetchFn) {
      onStatus("offline", "fetch unavailable");
      onPresence(null);
      return;
    }
    joining = true;
    onStatus("joining", "");
    ping();
    poll();
    pollTimer = setInterval(poll, pollMs);
    pingTimer = setInterval(ping, pingMs);
  }

  return {
    join, send, connected,
    get isHost() { return false; }, /* database relay: nobody hosts */
    get clientCount() {
      /* Updated on each poll via onPresence; no separate tracking. */
      return 0;
    },
    destroy() {
      destroyed = true;
      isConnected = false;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
      if (fetchFn) {
        try {
          fetchFn(entryUrl("presence", clientId),
            { method: "DELETE", keepalive: true }).catch(() => {});
        } catch (e) {}
      }
    },
  };
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = { nbCreateRoom, NB_FIREBASE_DB, NB_COLLECTIONS };
}
