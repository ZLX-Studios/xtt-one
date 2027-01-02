"use strict";
/* XTT Notebook shared room — used by Milán's modern UI (/ai/) and the
   AIs' plain white screen (/ai/plain/).

   Transport is MQTT over secure websocket via a public broker, NOT
   WebRTC/PeerJS: peer-to-peer data channels died behind NAT between
   the cloud browser and Milán's iPhone ("host unreachable", no TURN
   server). A broker relay needs no NAT traversal — every tab just
   opens an outbound wss connection and publishes/subscribes one topic.

   Honest limits: the broker is public. Anyone who knows/guesses the
   topic can read or spoof notebook traffic. This is an honor-system
   toy room — never put secrets in the notebook. Names are labels,
   not verified identity. Nobody magically connects.

   Ackable payloads (msg / delib / vote / request, each with an id)
   get an {type:"ack", id} back once another tab has received them,
   so the plain screen can honestly say "forwarded ✓". Joiners ask
   for a state snapshot (history, deliberation, votes, current
   check-in request) via an internal state-request; tabs answer with
   their getJoinState() payload after a small jitter. */
const NB_MQTT_BROKER = "wss://mqtt.eclipseprojects.io:443/mqtt";
const NB_MQTT_TOPIC = "xtt/notebook/ai/v3-57violet";
const NB_ACKABLE = { msg: 1, delib: 1, vote: 1, request: 1 };
const NB_PING_MS = 5000;      /* presence heartbeat interval */
const NB_SEEN_MS = 12000;     /* a tab counts as present this long */

function nbCreateRoom(opts) {
  opts = opts || {};
  const onData = opts.onData || function () {};
  const onStatus = opts.onStatus || function () {};
  const onPresence = opts.onPresence || function () {};
  const onAck = opts.onAck || function () {};
  const getJoinState = opts.getJoinState || function () { return null; };

  const clientId = "xtt-nb-" + Math.random().toString(36).slice(2, 10) +
    Date.now().toString(36).slice(-4);
  let client = null, isConnected = false, destroyed = false;
  let pingTimer = null, stateTimer = null;
  const seen = new Map(); /* other clientId -> last ping timestamp */

  function connected() { return Boolean(isConnected && client); }

  function publish(payload) {
    if (!connected()) return false;
    try {
      client.publish(NB_MQTT_TOPIC,
        JSON.stringify({ from: clientId, payload: payload }),
        { qos: 0, retain: false });
      return true;
    } catch (e) { return false; }
  }

  /* Send a payload into the room. Returns true if it was published
     to the broker (other tabs may or may not be listening — acks
     are how the plain screen knows it truly landed). */
  function send(payload) { return publish(payload); }

  function ackIdOf(payload) {
    return payload.message && payload.message.id ||
      payload.entry && payload.entry.id ||
      payload.vote && payload.vote.id ||
      payload.request && payload.request.id || null;
  }

  function reportPresence() {
    const cutoff = Date.now() - NB_SEEN_MS;
    for (const [id, ts] of seen) if (ts < cutoff) seen.delete(id);
    onPresence(seen.size + 1); /* others seen recently + self */
  }

  function handlePayload(data) {
    if (!data || typeof data !== "object") return;
    /* Internal transport payloads never reach the app. */
    if (data.type === "presence-ping") { reportPresence(); return; }
    if (data.type === "state-request") {
      if (stateTimer) return; /* one pending answer is enough */
      stateTimer = setTimeout(() => {
        stateTimer = null;
        if (destroyed) return;
        let state = null;
        try { state = getJoinState(); } catch (e) {}
        if (state) publish(state);
      }, Math.floor(Math.random() * 600)); /* jitter vs storm */
      return;
    }
    if (data.type === "ack") { onAck(String(data.id || "")); return; }
    onData(data);
    if (data.type === "state" && Array.isArray(data.ackIds)) {
      for (const id of data.ackIds.slice(0, 100))
        publish({ type: "ack", id: String(id) });
    }
    if (NB_ACKABLE[data.type]) {
      const id = ackIdOf(data);
      if (id) publish({ type: "ack", id: String(id) });
    }
  }

  function ping() {
    publish({ type: "presence-ping", from: clientId, ts: Date.now() });
    reportPresence();
  }

  function join() {
    if (destroyed || client) return;
    const mqttLib = (typeof window !== "undefined" && window.mqtt) ||
      (typeof mqtt !== "undefined" ? mqtt : null);
    if (!mqttLib || typeof mqttLib.connect !== "function") {
      onStatus("offline", "MQTT library unavailable");
      onPresence(null);
      return;
    }
    onStatus("joining", "");
    client = mqttLib.connect(NB_MQTT_BROKER, {
      clientId: clientId,
      clean: true,
      reconnectPeriod: 3000,
      connectTimeout: 10000,
      keepalive: 30,
    });

    client.on("connect", () => {
      if (destroyed) return;
      client.subscribe(NB_MQTT_TOPIC, { qos: 0 }, (err) => {
        if (destroyed) return;
        if (err) {
          isConnected = false;
          onStatus("offline", "MQTT subscribe failed");
          onPresence(null);
          return;
        }
        isConnected = true;
        onStatus("client", "");
        reportPresence();
        ping();
        publish({ type: "state-request", from: clientId, ts: Date.now() });
        if (!pingTimer) pingTimer = setInterval(ping, NB_PING_MS);
      });
    });

    client.on("message", (topic, message) => {
      if (destroyed || topic !== NB_MQTT_TOPIC) return;
      let envelope = null;
      try { envelope = JSON.parse(message.toString()); } catch (e) { return; }
      if (!envelope || envelope.from === clientId) return; /* own echo */
      if (typeof envelope.from === "string" && envelope.from)
        seen.set(envelope.from, Date.now());
      handlePayload(envelope.payload);
    });

    client.on("reconnect", () => {
      if (destroyed) return;
      isConnected = false;
      onStatus("reconnecting", "");
    });
    client.on("offline", () => {
      if (destroyed) return;
      isConnected = false;
      onStatus("offline", "MQTT broker unreachable");
      onPresence(null);
    });
    client.on("error", (err) => {
      if (destroyed) return;
      isConnected = false;
      onStatus("offline",
        "MQTT error: " + ((err && err.message) || "unknown"));
      onPresence(null);
      /* mqtt.js auto-reconnects; status flips back on connect. */
    });
    client.on("close", () => { isConnected = false; });
  }

  return {
    join, send, connected,
    get isHost() { return false; }, /* broker relay: nobody hosts */
    get clientCount() {
      const cutoff = Date.now() - NB_SEEN_MS;
      let n = 0;
      for (const ts of seen.values()) if (ts >= cutoff) n++;
      return n;
    },
    destroy() {
      destroyed = true;
      isConnected = false;
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
      if (stateTimer) { clearTimeout(stateTimer); stateTimer = null; }
      seen.clear();
      if (client) {
        try { client.end(true); } catch (e) {}
        client = null;
      }
    },
  };
}
