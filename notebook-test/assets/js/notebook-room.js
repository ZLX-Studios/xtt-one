"use strict";
/* XTT Notebook shared PeerJS room — used by Milán's modern UI (/ai/)
   and the AIs' plain white screen (/ai/plain/). First tab to arrive
   claims the room host id and hosts; everyone else joins it. The host
   fans payloads out and hands joiners a state snapshot (history,
   deliberation, votes, current check-in request) via getJoinState().
   Ackable payloads (msg / delib / vote / request, each with an id) get
   an {type:"ack", id} back once another tab has received them, so the
   plain screen can honestly say "forwarded ✓" instead of guessing.
   No host tab open = no live room. Nobody magically connects. */
const NB_ROOM_ID = "xtt-notebook-ai-v3";
const NB_ACKABLE = { msg: 1, delib: 1, vote: 1, request: 1 };

function nbCreateRoom(opts) {
  opts = opts || {};
  const onData = opts.onData || function () {};
  const onStatus = opts.onStatus || function () {};
  const onPresence = opts.onPresence || function () {};
  const onAck = opts.onAck || function () {};
  const getJoinState = opts.getJoinState || function () { return null; };

  let peer = null, hostConn = null, isHost = false;
  let clients = new Set(), reconnectTimer = null, destroyed = false;

  function connected() {
    return isHost ? Boolean(peer && !peer.destroyed)
      : Boolean(hostConn && hostConn.open);
  }
  function sendRaw(conn, payload) {
    try { conn.send(payload); return true; } catch (e) { return false; }
  }
  function fanOut(payload, exceptConn) {
    let sent = 0;
    for (const c of clients) if (c !== exceptConn && sendRaw(c, payload)) sent++;
    return sent;
  }
  /* Send a payload into the room. Returns true if it left this tab
     (host: fanned out, possibly to zero tabs yet; client: sent to host). */
  function send(payload) {
    if (isHost) { fanOut(payload, null); return true; }
    if (hostConn && hostConn.open) return sendRaw(hostConn, payload);
    return false;
  }
  function ackBack(conn, payload) {
    if (!payload || !NB_ACKABLE[payload.type]) return;
    const id = payload.message && payload.message.id ||
      payload.entry && payload.entry.id ||
      payload.vote && payload.vote.id ||
      payload.request && payload.request.id;
    if (id) sendRaw(conn, { type: "ack", id: String(id) });
  }
  function handleData(data, fromConn) {
    if (!data || typeof data !== "object") return;
    if (data.type === "ack") { onAck(String(data.id || "")); return; }
    if (data.type === "presence") {
      if (Number.isFinite(data.count))
        onPresence(Math.max(1, Math.min(999, data.count)));
      return;
    }
    onData(data);
    if (data.type === "state" && Array.isArray(data.ackIds)) {
      for (const id of data.ackIds.slice(0, 100))
        sendRaw(fromConn, { type: "ack", id: String(id) });
    }
    ackBack(fromConn, data);
    if (isHost && NB_ACKABLE[data.type]) fanOut(data, fromConn);
  }
  function broadcastPresence() {
    const n = clients.size + 1;
    onPresence(n);
    fanOut({ type: "presence", count: n }, null);
  }
  function teardown() {
    clients.clear(); hostConn = null; isHost = false;
    if (peer) { try { peer.destroy(); } catch (e) {} peer = null; }
  }
  function scheduleReconnect(ms) {
    if (destroyed || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!destroyed) join();
    }, ms || 6000);
  }
  function join() {
    if (destroyed) return;
    if (typeof Peer === "undefined") {
      onStatus("offline", "PeerJS unavailable");
      onPresence(null);
      return;
    }
    teardown();
    onStatus("joining", "");
    const peerOpts = { host: "0.peerjs.com", port: 443, path: "/", secure: true };
    peer = new Peer(NB_ROOM_ID, peerOpts);
    let settled = false;
    const hostTimeout = setTimeout(() => {
      if (!settled) { settled = true; becomeClient(peerOpts); }
    }, 15000);
    peer.on("open", () => {
      if (settled) return;
      settled = true; clearTimeout(hostTimeout);
      isHost = true;
      onStatus("host", "");
      broadcastPresence();
    });
    peer.on("connection", (conn) => {
      clients.add(conn);
      conn.on("open", () => {
        const state = getJoinState();
        if (state) sendRaw(conn, state);
        broadcastPresence();
      });
      conn.on("data", (d) => handleData(d, conn));
      const drop = () => { clients.delete(conn); broadcastPresence(); };
      conn.on("close", drop); conn.on("error", drop);
    });
    peer.on("error", (err) => {
      if (err && err.type === "unavailable-id" && !settled) {
        settled = true; clearTimeout(hostTimeout); becomeClient(peerOpts);
      } else if (isHost) {
        onStatus("reconnecting", "");
        scheduleReconnect(6000);
      }
    });
    peer.on("disconnected", () => { try { peer.reconnect(); } catch (e) {} });
  }
  function becomeClient(peerOpts) {
    teardown();
    peer = new Peer(undefined, peerOpts);
    peer.on("open", () => {
      hostConn = peer.connect(NB_ROOM_ID, { reliable: true });
      const joinTimeout = setTimeout(() => {
        if (!hostConn || !hostConn.open) {
          onStatus("offline", "Room host unreachable");
          scheduleReconnect(8000);
        }
      }, 8000);
      hostConn.on("open", () => {
        clearTimeout(joinTimeout);
        onStatus("client", "");
      });
      hostConn.on("data", (d) => handleData(d, hostConn));
      const drop = () => {
        onStatus("reconnecting", "");
        onPresence(null);
        scheduleReconnect(4000);
      };
      hostConn.on("close", drop); hostConn.on("error", drop);
    });
    peer.on("error", (err) => {
      onStatus("offline", "PeerJS error: " + ((err && err.type) || "unknown"));
      onPresence(null);
      scheduleReconnect(8000);
    });
  }
  return {
    join, send, connected,
    get isHost() { return isHost; },
    get clientCount() { return clients.size; },
    destroy() {
      destroyed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      teardown();
    },
  };
}
