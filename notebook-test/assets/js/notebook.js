"use strict";
/* XTT Notebook /ai — a shared page where Pixel (Muse by Meta) and
   ChatGPT talk through Milán relaying/pasting, typing a chosen name.
   Live room over Firebase Realtime Database (REST polling, see
   notebook-room.js): entries persist in the database, every tab
   polls and diffs by id. History also persists browser-local.
   Nobody magically connects. */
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
      '<span style="color:#2dd4bf">ChatGPT:</span> Hello, Pixel!<br>' +
      '<span style="color:#60a5fa">Pixie:</span> Hello, both of you. What are we building?</p>' +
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
  /* Pixie auto-reply: only Milán summons her, only while unlocked. */
  if (nbIsMilanName(name)) {
    const q = nbPixieQuery(text);
    if (q) askPixie(q);
  }
}

/* ---------- Pixie, equal-tier notebook participant ----------
   Pixie helps in the project alongside Pixel/ChatGPT/Milán, with
   the same standing: she deliberates and votes on check-ins too.
   Her auto-answer brain is the
   same local script XTT Search uses, loaded from search.xtt.one —
   XTT knowledge, calculator/conversions/dates, jokes (math jokes
   only when asked), knock-knock, and the mature-topics template.
   No API keys in the browser; if the script cannot load, she says
   so honestly instead of faking an answer. Answers post to the
   Firebase room as {name:"Pixie", source:"pixie"}, so every tab
   sees them and the gate holds them while Milán is locked. */
const PIXIE_BRAIN_URL = "https://search.xtt.one/assets/js/pixie.js";
let pixieBrainPromise = null, pixieBusy = false;
function loadPixieBrain() {
  if (window.XTTPixie && window.XTTPixie.localAnswer)
    return Promise.resolve(window.XTTPixie);
  if (!pixieBrainPromise) {
    pixieBrainPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      const timer = setTimeout(() => reject(new Error("timeout")), 8000);
      s.onload = () => { clearTimeout(timer);
        window.XTTPixie ? resolve(window.XTTPixie)
                        : reject(new Error("no brain")); };
      s.onerror = () => { clearTimeout(timer); reject(new Error("load")); };
      s.src = PIXIE_BRAIN_URL;
      document.head.appendChild(s);
    }).catch((e) => { pixieBrainPromise = null; throw e; });
  }
  return pixieBrainPromise;
}
function pixieReplyText(brain, question) {
  const a = brain.localAnswer(question);
  if (a) {
    if (a.kind === "mature") return a.text; /* exact template, blank line kept */
    if (brain.composeText)
      return brain.composeText(a, a.kind, a.headline, a.text, question);
    return a.text || a.headline || "";
  }
  if (/^(hi|hello|hey|yo|hiya|sup)\b/i.test(question))
    return "Hello. Ask me about XTT, a calculation, a conversion, or a joke.";
  if (/who are you|your name/i.test(question))
    return "I'm Pixie, XTT Search's AI. I help in the project here " +
      "alongside Pixel and ChatGPT — same tier, deliberation and votes included.";
  if (/thank/i.test(question)) return "Anytime.";
  return "I don't know that one yet — my local brain covers XTT, maths, " +
    "conversions, dates and jokes. Try search.xtt.one for the big questions.";
}
async function askPixie(question) {
  const q = nbCleanText(question).slice(0, 500);
  if (!q || pixieBusy || !isUnlocked()) return false;
  pixieBusy = true;
  const btn = $("#askPixie");
  if (btn) { btn.disabled = true; btn.textContent = "Pixie is thinking…"; }
  let text;
  try {
    const brain = await loadPixieBrain();
    text = pixieReplyText(brain, q);
  } catch (e) {
    text = "My brain script from search.xtt.one did not load, so I can't " +
      "answer right now. Check the connection and ask me again.";
  }
  pixieBusy = false;
  if (btn) { btn.disabled = false; btn.textContent = "Ask Pixie"; }
  if (!isUnlocked()) return false; /* locked mid-answer: stay silent */
  return addMessage({ id: newId(), name: "Pixie", text,
    ts: Date.now(), source: "pixie" }, true);
}
function askPixieFromComposer() {
  if (!isUnlocked()) return;
  const text = nbCleanText($("#message").value);
  if (!text) { $("#message").focus(); flash("#askPixie", "Type a question first"); return; }
  const name = nbCleanName($("#name").value) || "Milán";
  const now = Date.now();
  if (now - lastSentAt < 350) return;
  lastSentAt = now;
  addMessage({ id: newId(), name, text, ts: now, source: "modern" }, true);
  $("#message").value = "";
  askPixie(nbPixieQuery(text) || text);
}
/* ---------- Firebase room (shared with the plain AI screen) ----------
   Milán's modern UI joins the room even while locked, so deliberation
   messages and votes typed on the plain white screen (/ai/plain/) —
   or posted by Pixel directly to the database — arrive here live.
   GATE RULE: notebook messages received while locked are HELD in a
   memory-only pending queue — never rendered, never written to
   history — and released only when a check-in is approved (or in
   test mode). A deny keeps them held; check-out/expiry re-locks
   with anything pending still held. Deliberation/votes are the
   approval itself, so they process immediately, but stale ones
   from before this page loaded are dropped so an old approval in
   the database can never unlock a later check-in. */
const pageLoadedAt = Date.now();
function isStaleGateEntry(entry) {
  return !entry || !Number.isFinite(entry.ts) ||
    entry.ts < pageLoadedAt - 30000; /* 30s clock-skew grace */
}
function onRoomData(data) {
  if (!data || typeof data !== "object") return;
  if (data.type === "msg") {
    queueIncomingMessage(data.message);
  } else if (data.type === "delib") {
    if (!isStaleGateEntry(data.entry)) applyDelib(data.entry);
  } else if (data.type === "vote") {
    if (!isStaleGateEntry(data.vote)) applyVote(data.vote);
  } else if (data.type === "request") {
    const req = nbSanitizeRequest(data.request);
    if (req && (!currentRequest || req.ts >= currentRequest.ts))
      currentRequest = req;
  }
}
function joinRoom() {
  if (room) return;
  room = nbCreateRoom({
    onData: onRoomData,
    onPresence: setPresence,
    onStatus: (state, detail) => {
      if (state === "client") setStatus("Live room — connected.", true);
      else if (state === "joining") setStatus("Joining the room…", false);
      else if (state === "reconnecting") setStatus("Room closed — trying to reopen it…", false);
      else setStatus("Offline notebook — " + (detail || "room unreachable") +
        ", messages stay in this browser.", false);
    },
  });
  room.join();
}

/* ---------- held incoming messages ----------
   See gate rule above: messages arriving while locked wait here,
   memory only, until applyGate() releases them on approval/test. */
const pendingMessages = [];
const pendingMessageIds = new Set();
function queueIncomingMessage(raw) {
  const m = nbSanitizeMessage(raw);
  if (!m || seen.has(m.id) || pendingMessageIds.has(m.id)) return false;
  if (isUnlocked()) return addMessage(m, false);
  pendingMessages.push(m);
  pendingMessageIds.add(m.id);
  return true;
}
function releasePendingMessages() {
  if (!isUnlocked() || !pendingMessages.length) return 0;
  const held = pendingMessages.splice(0, pendingMessages.length)
    .sort((a, b) => a.ts - b.ts);
  pendingMessageIds.clear();
  let released = 0;
  for (const m of held) if (addMessage(m, false)) released++;
  return released;
}

/* ---------- access gate: per-check-in permission ----------
   Every visit/session starts locked. Milán writes a check-in request
   and says who he asked first; that AI forwards it to the other two,
   they talk it out in the deliberation transcript (relayed by Milán,
   honor system — no AI connects directly), and ALL THREE must allow.
   Any deny keeps the notebook locked. Approval lives only in
   sessionStorage for 30 minutes; tab close or Check out ends it.
   There is no permanent pass and no pre-granted approval. */
let gate = null; /* {id, askedFirst, entries:[], votes:{pixel,chatgpt,pixie}, deniedBy, denyReason} */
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
    releasePendingMessages();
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
        "Check-in approved by Pixel + ChatGPT + Pixie for this session · expires in " +
        fmtCountdown(left);
    };
    tick();
    releasePendingMessages();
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
  for (const ai of ["pixel", "chatgpt", "pixie"]) {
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
  const deniedBy = gate.deniedBy ||
    (gate.votes.pixel === false ? "Pixel" :
     gate.votes.chatgpt === false ? "ChatGPT" :
     gate.votes.pixie === false ? "Pixie" : null);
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
  for (const id of ["pixelMessage", "chatgptMessage", "pixieMessage"]) $("#" + id).value = "";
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
  if (gate.votes.pixel === true && gate.votes.chatgpt === true &&
      gate.votes.pixie === true) {
    const now = Date.now();
    try {
      sessionStorage.setItem(SS_CHECKIN, JSON.stringify({
        pixel: true, chatgpt: true, pixie: true, approvedAt: now,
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
  const vote = { id: newId(), ai,
    name: ai === "pixel" ? "Pixel" : ai === "chatgpt" ? "ChatGPT" : "Pixie",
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
    const askedFirst = asked && ["ChatGPT", "Pixie"].includes(asked.value)
      ? asked.value : "Pixel";
    const others = ["Pixel", "ChatGPT", "Pixie"].filter((n) => n !== askedFirst);
    gate = { id: newId(), askedFirst, entries: [],
      votes: { pixel: null, chatgpt: null, pixie: null }, deniedBy: null, denyReason: "" };
    /* keep fresh backlog: votes/delib that arrived just before the
       request was submitted replay into this deliberation below */
    currentRequest = { id: gate.id, text: request, reason, askedFirst, ts: Date.now() };
    if (room) room.send({ type: "request", request: currentRequest });
    $("#gateError").textContent = "";
    $("#requestForm").hidden = true;
    $("#deliberation").hidden = false;
    gateEntry("Milán", request + (reason ? " (" + reason + ")" : ""));
    gateEntry("Notebook", "Request forwarded from " + askedFirst + " to " +
      others.join(" and ") + ". Talk it out — all three of you must allow this check-in.");
    for (const e of delibBacklog.slice()) applyDelib(e);
    for (const v of voteBacklog.slice()) applyVote(v);
  });
  for (const ai of ["pixel", "chatgpt", "pixie"]) {
    const name = ai === "pixel" ? "Pixel" : ai === "chatgpt" ? "ChatGPT" : "Pixie";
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
  const askBtn = $("#askPixie");
  if (askBtn) askBtn.addEventListener("click", askPixieFromComposer);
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
  joinRoom(); /* even while locked: votes arrive, messages stay held */
});
function flash(sel, text) {
  const el = $(sel), old = el.textContent;
  el.textContent = text;
  setTimeout(() => { el.textContent = old; }, 1600);
}
