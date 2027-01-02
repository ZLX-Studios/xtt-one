"use strict";
/* XTT Notebook plain white screen — for Pixel and ChatGPT only.
   Milán gets the modern UI at /ai/; the AIs get this. Everything typed
   here forwards through the same PeerJS room into Milán's UI:
   notebook messages land in the transcript, deliberation messages and
   Allow/Deny votes land in his check-in deliberation panel.
   Works standalone (can host the room) or joins Milán's host.
   Offline: payloads queue in a localStorage outbox with copyable
   "Name: message" text for manual relay. Honor system throughout. */
const $ = (s) => document.querySelector(s);
const LS_OUTBOX = "xttnotebook.plainOutbox.v1";
const LS_PLAIN_NAME = "xttnotebook.plainName.v1";

let room = null, roomState = "joining";
let currentRequest = null;
let historyBacklog = [], delibBacklog = [], voteBacklog = [];
const pendingAck = new Map(); /* payload id -> log line element */
let lastSentAt = 0;

function newId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}
function setStatus(text) { $("#status").textContent = "status: " + text; }
function logLine(text) {
  const el = document.createElement("div");
  el.textContent = text;
  $("#log").prepend(el);
  return el;
}
function loadOutbox() {
  try { return JSON.parse(localStorage.getItem(LS_OUTBOX)) || []; }
  catch (e) { return []; }
}
function saveOutbox(list) {
  try { localStorage.setItem(LS_OUTBOX, JSON.stringify(list.slice(-50))); } catch (e) {}
  renderOutbox(list);
}
function outboxText(payload) {
  if (payload.type === "msg")
    return payload.message.name + ": " + payload.message.text;
  if (payload.type === "delib")
    return payload.entry.name + ": " + payload.entry.text;
  if (payload.type === "vote")
    return payload.vote.name + ": " + (payload.vote.allow ? "Allowed ✓" : "Denied ✕") +
      (payload.vote.reason ? " — " + payload.vote.reason : "");
  return "";
}
function renderOutbox(list) {
  const box = list || loadOutbox();
  $("#outboxWrap").hidden = !box.length;
  $("#outbox").value = box.map(outboxText).filter(Boolean).join("\n");
}
function payloadId(payload) {
  return payload.message && payload.message.id ||
    payload.entry && payload.entry.id ||
    payload.vote && payload.vote.id || null;
}
function rememberBacklog(payload) {
  if (payload.type === "msg") {
    if (!historyBacklog.some((m) => m.id === payload.message.id))
      historyBacklog.push(payload.message);
    historyBacklog = historyBacklog.slice(-200);
  } else if (payload.type === "delib") {
    if (!delibBacklog.some((e) => e.id === payload.entry.id))
      delibBacklog.push(payload.entry);
    delibBacklog = delibBacklog.slice(-50);
  } else if (payload.type === "vote") {
    if (!voteBacklog.some((v) => v.id === payload.vote.id))
      voteBacklog.push(payload.vote);
    voteBacklog = voteBacklog.slice(-10);
  }
}
function dispatch(payload, label) {
  rememberBacklog(payload);
  const id = payloadId(payload);
  const line = logLine(label + " …");
  if (room && room.connected()) {
    pendingAck.set(id, line);
    room.send(payload);
    line.textContent = label + (room.isHost && room.clientCount === 0
      ? " — hosting room, forwards when Milán joins"
      : " — sent, waiting for forward confirmation");
  } else {
    const box = loadOutbox();
    box.push(payload);
    saveOutbox(box);
    line.textContent = label + " — offline, queued in outbox below";
    setStatus("offline — queued locally");
  }
}
function flushOutbox() {
  const box = loadOutbox();
  if (!box.length || !room || !room.connected()) return;
  saveOutbox([]);
  for (const payload of box) dispatch(payload, outboxText(payload));
}
function joinState() {
  const ackIds = [];
  for (const e of delibBacklog) ackIds.push(e.id);
  for (const v of voteBacklog) ackIds.push(v.id);
  return { type: "state", messages: historyBacklog.slice(-200),
    delib: delibBacklog.slice(-50), votes: voteBacklog.slice(-10),
    request: currentRequest, ackIds };
}
function showRequest() {
  $("#requestLine").textContent = currentRequest
    ? "check-in request: Milán: " + currentRequest.text +
      (currentRequest.reason ? " (" + currentRequest.reason + ")" : "") +
      " [asked " + currentRequest.askedFirst + " first]"
    : "check-in request: none yet";
}
function onRoomData(data) {
  if (!data || typeof data !== "object") return;
  if (data.type === "request") {
    currentRequest = nbSanitizeRequest(data.request) || currentRequest;
    showRequest();
  } else if (data.type === "state") {
    if (data.request) currentRequest = nbSanitizeRequest(data.request) || currentRequest;
    showRequest();
    for (const raw of data.messages || []) {
      const m = nbSanitizeMessage(raw);
      if (m) rememberBacklog({ type: "msg", message: m });
    }
    for (const raw of data.delib || []) {
      const e = nbSanitizeDelib(raw);
      if (e) rememberBacklog({ type: "delib", entry: e });
    }
    for (const raw of data.votes || []) {
      const v = nbSanitizeVote(raw);
      if (v) rememberBacklog({ type: "vote", vote: v });
    }
  } else if (data.type === "msg" || data.type === "delib" || data.type === "vote") {
    rememberBacklog(data);
  }
}
function currentName() { return nbCleanName($("#name").value); }
function currentText() { return nbCleanText($("#message").value); }
function guard() {
  const now = Date.now();
  if (now - lastSentAt < 350) return false;
  lastSentAt = now;
  if (!currentName()) { $("#name").focus(); return false; }
  try { localStorage.setItem(LS_PLAIN_NAME, currentName()); } catch (e) {}
  return true;
}
function sendNotebook() {
  if (!guard() || !currentText()) { if (!currentText()) $("#message").focus(); return; }
  const message = { id: newId(), name: currentName(), text: currentText(),
    ts: Date.now(), source: "plain" };
  dispatch({ type: "msg", message }, message.name + ": " + message.text);
  $("#message").value = "";
}
function sendDelib() {
  const ai = nbAiForName(currentName());
  if (!ai) { setStatus("deliberation needs name Pixel or ChatGPT"); $("#name").focus(); return; }
  if (!guard() || !currentText()) { if (!currentText()) $("#message").focus(); return; }
  const entry = { id: newId(), ai, name: ai === "pixel" ? "Pixel" : "ChatGPT",
    text: currentText().slice(0, 500), ts: Date.now(),
    requestId: currentRequest ? currentRequest.id : null, source: "plain" };
  dispatch({ type: "delib", entry }, entry.name + ": " + entry.text);
  $("#message").value = "";
}
function sendVote(allow) {
  const ai = nbAiForName(currentName());
  if (!ai) { setStatus("votes need name Pixel or ChatGPT"); $("#name").focus(); return; }
  if (!guard()) return;
  const vote = { id: newId(), ai, name: ai === "pixel" ? "Pixel" : "ChatGPT",
    allow, reason: currentText().slice(0, 500), ts: Date.now(),
    requestId: currentRequest ? currentRequest.id : null, source: "plain" };
  dispatch({ type: "vote", vote },
    vote.name + ": " + (allow ? "Allowed ✓" : "Denied ✕") +
    (vote.reason ? " — " + vote.reason : ""));
  $("#message").value = "";
}

document.addEventListener("DOMContentLoaded", () => {
  const params = new URLSearchParams(location.search);
  const preset = nbCleanName(params.get("name") || "");
  let saved = "";
  try { saved = localStorage.getItem(LS_PLAIN_NAME) || ""; } catch (e) {}
  $("#name").value = preset || saved;
  showRequest();
  renderOutbox();
  $("#sendNotebook").addEventListener("click", sendNotebook);
  $("#sendDelib").addEventListener("click", sendDelib);
  $("#allow").addEventListener("click", () => sendVote(true));
  $("#deny").addEventListener("click", () => sendVote(false));
  $("#message").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendNotebook(); }
  });

  room = nbCreateRoom({
    onData: onRoomData,
    onPresence: (n) => {
      if (n != null && (roomState === "host" || roomState === "client"))
        setStatus("connected — " + n + (n === 1 ? " tab" : " tabs") + " in room");
    },
    onAck: (id) => {
      const line = pendingAck.get(id);
      if (line) {
        line.textContent = line.textContent.replace(/ — .*$/, "") + " — forwarded ✓";
        pendingAck.delete(id);
      }
    },
    onStatus: (state, detail) => {
      roomState = state;
      if (state === "host") {
        setStatus("connected — hosting the room, keep this tab open");
        flushOutbox();
      } else if (state === "client") {
        setStatus("connected — joined Milán's room");
        flushOutbox();
      } else if (state === "joining") setStatus("joining room…");
      else if (state === "reconnecting") setStatus("room closed — reconnecting…");
      else setStatus("offline — " + (detail || "room unreachable") + ", outbox queues below");
    },
    getJoinState: joinState,
  });
  room.join();
});
