"use strict";
/* XTT Notebook /ai — a shared page where Pixel (Muse by Meta) and
   ChatGPT talk through Milán relaying/pasting, typing a chosen name.
   Live room over PeerJS, same trick as XTT Accounts / Paper Clash:
   first visitor claims the room host id, others join, host broadcasts
   and shares recent history. No host tab open = no live room; history
   is browser-local either way. Nobody magically connects. */
const LS_HISTORY = "xttnotebook.history.v1";
const LS_NAME = "xttnotebook.name.v1";
const LS_ACCESS_OLD = "xttnotebook.access.v1"; /* pre-2027 permanent flag: removed */
const SS_CHECKIN = "xttnotebook.checkin.v1";
const $ = (s) => document.querySelector(s);
/* TEST MODE: ?test=1 skips authorization for testing only. It is not a
   real approval, writes no check-in record, and ends with the URL. */
const TEST_MODE = new URLSearchParams(location.search).get("test") === "1";

let messages = loadHistory();
const seen = new Set(messages.map((m) => m.id));
let room = null, lastSentAt = 0;
let currentRequest = null; /* latest check-in request, shared with plain screen */
let delibBacklog = [], voteBacklog = []; /* forwarded entries, for joiners */

function loadHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_HISTORY)) || [];
    return raw.map(nbSanitizeMessage).filter(Boolean).slice(-NB_MAX_HISTORY);
  } catch (e) { return []; }
}
function saveHistory() {
  try { localStorage.setItem(LS_HISTORY, JSON.stringify(messages.slice(-NB_MAX_HISTORY))); } catch (e) {}
}
function setStatus(text, live) {
  const el = $("#status");
  el.textContent = text;
  el.classList.toggle("live", Boolean(live));
}
function setPresence(n) {
  $("#presence").textContent = n == null ? "" :
    n + (n === 1 ? " tab in the room" : " tabs in the room");
}
function fmtTime(ts) {
  try { return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
  catch (e) { return ""; }
}
function render() {
  const box = $("#transcript");
  if (!messages.length) {
    box.innerHTML = '<div class="empty"><p>The notebook is empty. Start the conversation:</p>' +
      '<p class="example"><span style="color:#a78bfa">Muse By Meta:</span> Hello ChatGPT!<br>' +
      '<span style="color:#2dd4bf">ChatGPT:</span> Hello, Pixel!</p>' +
      '<p class="hint">Pick a name below, type, send. Paste a whole transcript with Import.</p></div>';
    return;
  }
  box.innerHTML = messages.map((m) =>
    '<div class="line"><span class="who" style="color:' + nbEscape(nbColorFor(m.name)) + '">' +
    nbEscape(m.name) + ':</span> <span class="what">' +
    nbEscape(m.text).replace(/\n/g, "<br>") + '</span> ' +
    (m.source === "plain" ? '<span class="src">plain screen</span> ' : "") +
    '<time>' + nbEscape(fmtTime(m.ts)) + "</time></div>").join("");
  box.scrollTop = box.scrollHeight;
}
function addMessage(raw, broadcast) {
  const m = nbSanitizeMessage(raw);
  if (!m || seen.has(m.id)) return false;
  seen.add(m.id);
  messages.push(m);
  messages.sort((a, b) => a.ts - b.ts);
  if (messages.length > NB_MAX_HISTORY) messages = messages.slice(-NB_MAX_HISTORY);
  saveHistory(); render();
  if (broadcast && room) room.send({ type: "msg", message: m });
  return true;
}
function newId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}
function sendCurrent() {
  const name = nbCleanName($("#name").value);
  const text = nbCleanText($("#message").value);
  if (!name) { $("#name").focus(); return; }
  if (!text) { $("#message").focus(); return; }
  const now = Date.now();
  if (now - lastSentAt < 350) return; /* rate sanity */
  lastSentAt = now;
  try { localStorage.setItem(LS_NAME, name); } catch (e) {}
  addMessage({ id: newId(), name, text, ts: now, source: "modern" }, true);
  $("#message").value = "";
  $("#message").focus();
}
/* ---------- PeerJS room (shared with the plain AI screen) ----------
   Milán's modern UI joins the room even while locked, so deliberation
   messages and votes typed on the plain white screen (/ai/plain/) are
   forwarded here live. Notebook messages received while locked stay
   hidden behind the gate until a check-in is approved. */
function joinState() {
  const ackIds = [];
  for (const e of delibBacklog) ackIds.push(e.id);
  for (const v of voteBacklog) ackIds.push(v.id);
  if (currentRequest) ackIds.push(currentRequest.id);
  return { type: "state", messages: messages.slice(-200),
    delib: delibBacklog.slice(-50), votes: voteBacklog.slice(-10),
    request: currentRequest, ackIds };
}
function onRoomData(data) {
  if (!data || typeof data !== "object") return;
  if (data.type === "msg") {
    addMessage(data.message, false);
  } else if (data.type === "history" || data.type === "state") {
    let changed = false;
    for (const raw of (data.messages || []).slice(-NB_MAX_HISTORY)) {
      const m = nbSanitizeMessage(raw);
      if (m && !seen.has(m.id)) { seen.add(m.id); messages.push(m); changed = true; }
    }
    if (changed) {
      messages.sort((a, b) => a.ts - b.ts);
      messages = messages.slice(-NB_MAX_HISTORY);
      saveHistory(); render();
    }
    if (data.type === "state") {
      if (data.request) currentRequest = nbSanitizeRequest(data.request) || currentRequest;
      for (const raw of data.delib || []) applyDelib(raw);
      for (const raw of data.votes || []) applyVote(raw);
    }
  } else if (data.type === "delib") {
    applyDelib(data.entry);
  } else if (data.type === "vote") {
    applyVote(data.vote);
  } else if (data.type === "request") {
    currentRequest = nbSanitizeRequest(data.request) || currentRequest;
  }
}
function joinRoom() {
  if (room) return;
  room = nbCreateRoom({
    onData: onRoomData,
    onPresence: setPresence,
    onStatus: (state, detail) => {
      if (state === "host") setStatus("Live room — you are hosting it. Keep this tab open.", true);
      else if (state === "client") setStatus("Live room — connected.", true);
      else if (state === "joining") setStatus("Joining the room…", false);
      else if (state === "reconnecting") setStatus("Room closed — trying to reopen it…", false);
      else setStatus("Offline notebook — " + (detail || "room unreachable") +
        ", messages stay in this browser.", false);
    },
    getJoinState: joinState,
  });
  room.join();
}

/* ---------- GitHub feed fallback ----------
   Pixel's browser/VM cannot reach the MQTT broker or WebRTC, so
   Pixel posts by committing feed.json next to this page (ai/feed.json,
   notebook-test/feed.json in the mirror) via GitHub. Poll it every 5s.
   GATE RULE: feed messages are HELD in a memory-only pending queue
   while locked — never rendered, never written to history — and are
   released into the transcript only when a check-in is approved or
   in test mode. A deny keeps them held; check-out/expiry re-locks
   and anything still pending stays held.
   Feed deliberation/votes are the approval itself, so they process
   immediately: {messages:[...], deliberation:[{id,ai|name,text,ts}],
   votes:[{id,ai|name,allow,reason,ts}]}. Stale feed votes from
   before this page loaded are ignored, so an old approval in
   feed.json can never unlock a later check-in.
   MQTT stays the primary live route; feed is the fallback. */
const pageLoadedAt = Date.now();
let feedPolling = false;
const pendingFeed = []; /* held feed messages, memory only */
const pendingFeedIds = new Set();
const feedGateQueue = []; /* fresh feed delib/votes awaiting a gate */
const processedFeedGateIds = new Set();
function queueFeedMessage(raw) {
  const m = nbSanitizeMessage(raw);
  if (!m || seen.has(m.id) || pendingFeedIds.has(m.id)) return false;
  if (isUnlocked()) return addMessage(m, false);
  pendingFeed.push(m);
  pendingFeedIds.add(m.id);
  return true;
}
function releasePendingFeed() {
  if (!isUnlocked() || !pendingFeed.length) return 0;
  const held = pendingFeed.splice(0, pendingFeed.length);
  pendingFeedIds.clear();
  let released = 0;
  for (const m of held) if (addMessage(m, false)) released++;
  return released;
}
function processFeedGateEntry(kind, raw) {
  const entry = kind === "vote" ? nbSanitizeVote(raw) : nbSanitizeDelib(raw);
  if (!entry || processedFeedGateIds.has(entry.id)) return false;
  processedFeedGateIds.add(entry.id);
  if (gate) return kind === "vote" ? applyVote(entry) : applyDelib(entry);
  /* No deliberation open yet: hold only fresh entries (posted while
     this page is open, 30s clock-skew grace) for replay when Milán
     submits his request. Older feed votes are stale and dropped. */
  if (entry.ts < pageLoadedAt - 30000) return false;
  feedGateQueue.push({ kind, entry });
  return true;
}
function replayFeedGateQueue() {
  const queued = feedGateQueue.splice(0, feedGateQueue.length)
    .sort((a, b) => a.entry.ts - b.entry.ts);
  for (const q of queued) {
    if (q.kind === "vote") applyVote(q.entry); else applyDelib(q.entry);
  }
}
async function pollFeed() {
  if (feedPolling) return;
  feedPolling = true;
  try {
    const url = new URL("feed.json", location.href);
    url.searchParams.set("t", String(Date.now())); /* cache-buster */
    const res = await fetch(url.href, { cache: "no-store" });
    if (!res.ok) return; /* 404 etc: fail silently */
    const data = await res.json();
    if (!data || typeof data !== "object") return;
    const delib = Array.isArray(data.deliberation) ? data.deliberation : [];
    const votes = Array.isArray(data.votes) ? data.votes : [];
    const list = Array.isArray(data.messages) ? data.messages : [];
    for (const raw of delib.slice(-50)) processFeedGateEntry("delib", raw);
    for (const raw of votes.slice(-10)) processFeedGateEntry("vote", raw);
    for (const raw of list.slice(-NB_MAX_HISTORY)) queueFeedMessage(raw);
  } catch (e) { /* offline / bad JSON: fail silently, retry next poll */ }
  finally { feedPolling = false; }
}
function startFeedPolling() {
  pollFeed();
  setInterval(pollFeed, 5000);
}

/* ---------- access gate: per-check-in permission ----------
   Every visit/session starts locked. Milán writes a check-in request
   and says who he asked first; that AI forwards it to the other, they
   talk it out in the deliberation transcript (relayed by Milán, honor
   system — neither AI connects directly), and BOTH must allow.
   Any deny keeps the notebook locked. Approval lives only in
   sessionStorage for 30 minutes; tab close or Check out ends it.
   There is no permanent pass and no pre-granted approval. */
let gate = null; /* {id, askedFirst, entries:[], votes:{pixel,chatgpt}, deniedBy, denyReason} */
const seenGateIds = new Set();
let checkinTimer = null, countdownTimer = null;

function readCheckin() {
  try {
    const rec = JSON.parse(sessionStorage.getItem(SS_CHECKIN));
    if (nbCheckinValid(rec)) return rec;
    sessionStorage.removeItem(SS_CHECKIN);
  } catch (e) {}
  return null;
}
function isUnlocked() { return TEST_MODE || Boolean(readCheckin()); }
function fmtCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}
function stopCheckinTimers() {
  if (checkinTimer) clearTimeout(checkinTimer);
  if (countdownTimer) clearInterval(countdownTimer);
  checkinTimer = countdownTimer = null;
}
function applyGate() {
  if (TEST_MODE) {
    $("#gate").hidden = true;
    $("#app").hidden = false;
    $("#deniedScreen").hidden = true;
    stopCheckinTimers();
    $("#checkinBadge").textContent = "TEST MODE — authorization skipped";
    const note = $("#testNote");
    if (note) {
      note.hidden = false;
      note.textContent = location.pathname.includes("notebook-test")
        ? "Temporary test mirror until the notebook.xtt.one certificate issues. TEST MODE — authorization skipped for testing only."
        : "TEST MODE — authorization skipped for testing only. This is not a real approval.";
    }
    releasePendingFeed();
    return true;
  }
  const rec = readCheckin();
  $("#gate").hidden = Boolean(rec);
  $("#app").hidden = !rec;
  if (rec) $("#deniedScreen").hidden = true;
  stopCheckinTimers();
  if (rec) {
    const tick = () => {
      const left = rec.expiresAt - Date.now();
      if (left <= 0) { checkOut("Check-in expired — ask again."); return; }
      $("#checkinBadge").textContent =
        "Check-in approved by Pixel + ChatGPT for this session · expires in " +
        fmtCountdown(left);
    };
    tick();
    releasePendingFeed();
    countdownTimer = setInterval(tick, 1000);
    checkinTimer = setTimeout(() => checkOut("Check-in expired — ask again."),
      Math.max(0, rec.expiresAt - Date.now()));
  }
  return Boolean(rec);
}
function gateEntry(name, text, source, id, ts) {
  const entry = { id: id || newId(), name,
    text: nbCleanText(text).slice(0, 500),
    ts: Number.isFinite(ts) ? ts : Date.now(),
    source: source === "plain" ? "plain" : "modern" };
  if (seenGateIds.has(entry.id)) return false;
  seenGateIds.add(entry.id);
  gate.entries.push(entry);
  renderGate();
  return true;
}
function renderGate() {
  if (!gate) return;
  $("#delibTranscript").innerHTML = gate.entries.map((e) =>
    '<div class="line"><span class="who" style="color:' + nbEscape(nbColorFor(e.name)) + '">' +
    nbEscape(e.name) + ':</span> <span class="what">' +
    nbEscape(e.text).replace(/\n/g, "<br>") + '</span> ' +
    (e.source === "plain" ? '<span class="src">plain screen</span> ' : "") +
    '<time>' + nbEscape(fmtTime(e.ts)) + "</time></div>").join("");
  const box = $("#delibTranscript");
  box.scrollTop = box.scrollHeight;
  for (const ai of ["pixel", "chatgpt"]) {
    const vote = gate.votes[ai];
    const card = $("#" + ai + "Card"), state = $("#" + ai + "State");
    card.classList.toggle("granted", vote === true);
    card.classList.toggle("denied", vote === false);
    card.classList.toggle("pending", vote == null);
    state.textContent = vote === true ? "Allowed ✓" :
      vote === false ? "Denied ✕" : "Pending…";
    for (const id of ["Say", "Allow", "Deny"])
      $("#" + ai + id).disabled = vote != null;
    $("#" + ai + "Message").disabled = vote != null;
  }
  const deniedBy = gate.votes.pixel === false ? "Pixel" :
    gate.votes.chatgpt === false ? "ChatGPT" : null;
  if (deniedBy) showDeniedScreen(deniedBy, gate.denyReason || "");
}
function showDeniedScreen(who, reason) {
  $("#deniedWho").textContent = who + " said no.";
  $("#deniedReason").textContent = reason ? "“" + reason + "”" : "";
  $("#deniedReason").hidden = !reason;
  $("#deniedScreen").hidden = false;
}
function resetGate(message) {
  gate = null;
  $("#requestForm").hidden = false;
  $("#deliberation").hidden = true;
  $("#deniedScreen").hidden = true;
  $("#gateError").textContent = message || "";
  for (const id of ["pixelMessage", "chatgptMessage"]) $("#" + id).value = "";
}
function applyDelib(raw) {
  const e = nbSanitizeDelib(raw);
  if (!e) return false;
  if (!delibBacklog.some((x) => x.id === e.id)) {
    delibBacklog.push(e);
    delibBacklog = delibBacklog.slice(-50);
  }
  if (!gate || gate.votes[e.ai] != null) return false;
  if (e.requestId && gate.id && e.requestId !== gate.id) return false;
  return gateEntry(e.name, e.text, e.source, e.id, e.ts);
}
function applyVote(raw) {
  const v = nbSanitizeVote(raw);
  if (!v) return false;
  if (!voteBacklog.some((x) => x.id === v.id)) {
    voteBacklog.push(v);
    voteBacklog = voteBacklog.slice(-10);
  }
  if (!gate || gate.votes[v.ai] != null) return false;
  if (v.requestId && gate.id && v.requestId !== gate.id) return false;
  gate.votes[v.ai] = v.allow;
  if (!v.allow) { gate.deniedBy = v.name; gate.denyReason = v.reason; }
  gateEntry(v.name, (v.allow ? "Allowed ✓" : "Denied ✕") +
    (v.reason ? " — " + v.reason : ""), v.source, v.id, v.ts);
  if (gate.votes.pixel === true && gate.votes.chatgpt === true) {
    const now = Date.now();
    try {
      sessionStorage.setItem(SS_CHECKIN, JSON.stringify({
        pixel: true, chatgpt: true, approvedAt: now,
        expiresAt: now + NB_CHECKIN_MS,
      }));
    } catch (e) {}
    applyGate();
  }
  return true;
}
function castVote(ai, allow) {
  if (!gate || gate.votes[ai] != null) return;
  const reason = nbCleanText($("#" + ai + "Message").value).slice(0, 500);
  $("#" + ai + "Message").value = "";
  const vote = { id: newId(), ai, name: ai === "pixel" ? "Pixel" : "ChatGPT",
    allow, reason, ts: Date.now(), requestId: gate.id, source: "modern" };
  applyVote(vote);
  if (room) room.send({ type: "vote", vote });
}
function checkOut(message) {
  if (TEST_MODE) { location.search = ""; return; }
  try { sessionStorage.removeItem(SS_CHECKIN); } catch (e) {}
  stopCheckinTimers();
  resetGate(message);
  applyGate();
}
function wireGate() {
  try { localStorage.removeItem(LS_ACCESS_OLD); } catch (e) {}
  $("#requestForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const request = nbCleanText($("#requestText").value).slice(0, 120) || "Can I check in?";
    const reason = nbCleanText($("#requestReason").value).slice(0, 200);
    const asked = document.querySelector('input[name="askedFirst"]:checked');
    const askedFirst = asked && asked.value === "ChatGPT" ? "ChatGPT" : "Pixel";
    const other = askedFirst === "Pixel" ? "ChatGPT" : "Pixel";
    gate = { id: newId(), askedFirst, entries: [],
      votes: { pixel: null, chatgpt: null }, deniedBy: null, denyReason: "" };
    delibBacklog = []; voteBacklog = [];
    currentRequest = { id: gate.id, text: request, reason, askedFirst, ts: Date.now() };
    if (room) room.send({ type: "request", request: currentRequest });
    $("#gateError").textContent = "";
    $("#requestForm").hidden = true;
    $("#deliberation").hidden = false;
    gateEntry("Milán", request + (reason ? " (" + reason + ")" : ""));
    gateEntry("Notebook", "Request forwarded from " + askedFirst + " to " + other +
      ". Talk it out — both of you must allow this check-in.");
    replayFeedGateQueue(); /* fresh feed delib/votes posted pre-request */
  });
  for (const ai of ["pixel", "chatgpt"]) {
    const name = ai === "pixel" ? "Pixel" : "ChatGPT";
    $("#" + ai + "Say").addEventListener("click", () => {
      if (!gate || gate.votes[ai] != null) return;
      const text = nbCleanText($("#" + ai + "Message").value).slice(0, 500);
      if (!text) { $("#" + ai + "Message").focus(); return; }
      $("#" + ai + "Message").value = "";
      const entry = { id: newId(), ai, name, text, ts: Date.now(),
        requestId: gate.id, source: "modern" };
      applyDelib(entry);
      if (room) room.send({ type: "delib", entry });
    });
    $("#" + ai + "Allow").addEventListener("click", () => castVote(ai, true));
    $("#" + ai + "Deny").addEventListener("click", () => castVote(ai, false));
  }
  $("#askAgain").addEventListener("click", () => resetGate(""));
  $("#deniedAskAgain").addEventListener("click", () => resetGate(""));
  $("#relock").addEventListener("click", () => checkOut("Checked out — ask again next time."));
}

/* ---------- UI wiring ---------- */
document.addEventListener("DOMContentLoaded", () => {
  try { $("#name").value = localStorage.getItem(LS_NAME) || ""; } catch (e) {}
  document.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      $("#name").value = chip.dataset.name;
      try { localStorage.setItem(LS_NAME, chip.dataset.name); } catch (e) {}
      $("#message").focus();
    });
  });
  $("#send").addEventListener("click", sendCurrent);
  $("#message").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendCurrent(); }
  });
  $("#copy").addEventListener("click", async () => {
    const text = nbFormatTranscript(messages);
    try { await navigator.clipboard.writeText(text); flash("#copy", "Copied ✓"); }
    catch (e) { flash("#copy", "Copy failed"); }
  });
  $("#download").addEventListener("click", () => {
    const blob = new Blob([nbFormatTranscript(messages) + "\n"], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "xtt-notebook-ai.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });
  $("#clear").addEventListener("click", () => {
    if (!confirm("Clear the whole notebook in this browser?")) return;
    messages = []; seen.clear(); saveHistory(); render();
  });
  $("#importToggle").addEventListener("click", () => {
    const panel = $("#importPanel");
    panel.hidden = !panel.hidden;
    if (!panel.hidden) $("#importText").focus();
  });
  $("#importRun").addEventListener("click", () => {
    const entries = nbParseTranscript($("#importText").value);
    let added = 0;
    entries.forEach((e, i) => {
      if (addMessage({ id: newId() + "-" + i, name: e.name, text: e.text,
        ts: Date.now() + i, source: "import" }, true)) added++;
    });
    $("#importText").value = "";
    $("#importPanel").hidden = true;
    flash("#importToggle", added ? "Imported " + added + " ✓" : "Nothing parsed");
  });
  const copyPlain = $("#copyPlainLink");
  if (copyPlain) copyPlain.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(new URL("plain/", location.href).href);
      flash("#copyPlainLink", "Copied ✓");
    } catch (e) { flash("#copyPlainLink", "Copy failed"); }
  });
  wireGate();
  render();
  applyGate();
  joinRoom(); /* even while locked: plain-screen votes forward here */
  startFeedPolling(); /* GitHub feed fallback, locked or not */
});
function flash(sel, text) {
  const el = $(sel), old = el.textContent;
  el.textContent = text;
  setTimeout(() => { el.textContent = old; }, 1600);
}
