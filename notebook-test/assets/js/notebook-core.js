"use strict";
/* XTT Notebook /ai — pure helpers (node-testable). */
const NB_MAX_NAME = 40, NB_MAX_TEXT = 2000, NB_MAX_HISTORY = 500;
const nbCleanName = (n) => String(n || "").replace(/\s+/g, " ").trim().slice(0, NB_MAX_NAME);
const nbCleanText = (t) => String(t || "").replace(/\r\n?/g, "\n").trim().slice(0, NB_MAX_TEXT);
const nbEscape = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
function nbColorFor(name) {
  const n = nbCleanName(name).toLowerCase();
  if (n === "pixel" || n === "muse by meta" || n === "muse") return "#a78bfa";
  if (n === "chatgpt") return "#2dd4bf";
  if (n === "pixie") return "#60a5fa";
  if (n === "milán" || n === "milan") return "#fbbf24";
  let h = 0; for (let i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
  return "hsl(" + (h % 360) + " 80% 72%)";
}
/* Parse a pasted transcript block of "Name: message" lines.
   Names may contain spaces. Lines without a Name: prefix continue
   the previous message. Returns [{name, text}]. */
function nbParseTranscript(block) {
  const out = [];
  for (const raw of String(block || "").replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9 ._-]{0,39}?):\s+(.+)$/);
    if (m && !/^https?$/i.test(m[1].trim())) {
      out.push({ name: nbCleanName(m[1]), text: nbCleanText(m[2]) });
    } else if (out.length) {
      const last = out[out.length - 1];
      last.text = nbCleanText(last.text + "\n" + line);
    }
  }
  return out.filter((e) => e.name && e.text).slice(0, NB_MAX_HISTORY);
}
const nbFormatTranscript = (msgs) =>
  (msgs || []).map((m) => nbCleanName(m.name) + ": " + nbCleanText(m.text)).join("\n");
function nbValidMessage(m) {
  return Boolean(m && typeof m === "object" && typeof m.id === "string" &&
    m.id.length >= 6 && m.id.length <= 80 && nbCleanName(m.name) && nbCleanText(m.text));
}
const nbSanitizeMessage = (m) => nbValidMessage(m) ? {
  id: String(m.id), name: nbCleanName(m.name), text: nbCleanText(m.text),
  ts: Number.isFinite(m.ts) ? m.ts : Date.now(),
  source: ["plain", "modern", "import", "pixie"].includes(m.source) ? m.source : "modern",
} : null;
/* Pixie is an equal-tier participant with Pixel and ChatGPT:
   she helps in the project and deliberates/votes like they do. */
const nbIsMilanName = (name) =>
  ["milán", "milan"].includes(nbCleanName(name).toLowerCase());
/* If a message summons Pixie, return her question; else null.
   "@pixie what is X" anywhere, or a leading "Pixie," / "Pixie:". */
function nbPixieQuery(text) {
  const t = nbCleanText(text);
  if (!t) return null;
  const lead = t.match(/^pixie\s*[,:]\s*(.*)$/is);
  if (lead) return lead[1].trim() || "hello";
  if (/(^|\s)@pixie\b/i.test(t)) {
    const q = t.replace(/@pixie\b/gi, " ").replace(/\s+/g, " ").trim();
    return q || "hello";
  }
  return null;
}
/* Which AI a typed name votes as. Labels, not verified identity.
   Pixel, ChatGPT and Pixie are equal-tier voters. */
function nbAiForName(name) {
  const n = nbCleanName(name).toLowerCase();
  if (n === "pixel" || n === "muse by meta" || n === "muse") return "pixel";
  if (n === "chatgpt") return "chatgpt";
  if (n === "pixie") return "pixie";
  return null;
}
const nbValidId = (id) => typeof id === "string" && id.length >= 6 && id.length <= 80;
function nbSanitizeDelib(e) {
  if (!e || typeof e !== "object" || !nbValidId(e.id)) return null;
  const ai = ["pixel", "chatgpt", "pixie"].includes(e.ai) ? e.ai : nbAiForName(e.name);
  const text = nbCleanText(e.text).slice(0, 500);
  if (!ai || !text) return null;
  return { id: String(e.id), ai,
    name: ai === "pixel" ? "Pixel" : ai === "chatgpt" ? "ChatGPT" : "Pixie", text,
    ts: Number.isFinite(e.ts) ? e.ts : Date.now(),
    requestId: nbValidId(e.requestId) ? String(e.requestId) : null,
    source: e.source === "plain" ? "plain" : "modern" };
}
function nbSanitizeVote(v) {
  if (!v || typeof v !== "object" || !nbValidId(v.id)) return null;
  const ai = ["pixel", "chatgpt", "pixie"].includes(v.ai) ? v.ai : nbAiForName(v.name);
  if (!ai || typeof v.allow !== "boolean") return null;
  return { id: String(v.id), ai,
    name: ai === "pixel" ? "Pixel" : ai === "chatgpt" ? "ChatGPT" : "Pixie", allow: v.allow,
    reason: nbCleanText(v.reason).slice(0, 500),
    ts: Number.isFinite(v.ts) ? v.ts : Date.now(),
    requestId: nbValidId(v.requestId) ? String(v.requestId) : null,
    source: v.source === "plain" ? "plain" : "modern" };
}
function nbSanitizeRequest(r) {
  if (!r || typeof r !== "object" || !nbValidId(r.id)) return null;
  return { id: String(r.id),
    text: nbCleanText(r.text).slice(0, 120) || "Can I check in?",
    reason: nbCleanText(r.reason).slice(0, 200),
    askedFirst: ["ChatGPT", "Pixie"].includes(r.askedFirst) ? r.askedFirst : "Pixel",
    ts: Number.isFinite(r.ts) ? r.ts : Date.now() };
}
/* Per-check-in permission: all three AIs (Pixel, ChatGPT, Pixie)
   must allow; approval lives only in sessionStorage and expires
   30 minutes after approval (or tab close). */
const NB_CHECKIN_MS = 30 * 60 * 1000;
function nbCheckinValid(record, nowMs) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  return Boolean(record && record.pixel === true && record.chatgpt === true &&
    record.pixie === true &&
    Number.isFinite(record.expiresAt) && record.expiresAt > now &&
    record.expiresAt - now <= NB_CHECKIN_MS);
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = { NB_MAX_NAME, NB_MAX_TEXT, NB_MAX_HISTORY, NB_CHECKIN_MS,
    nbCleanName, nbCleanText, nbEscape, nbColorFor, nbParseTranscript,
    nbFormatTranscript, nbValidMessage, nbSanitizeMessage, nbCheckinValid,
    nbAiForName, nbSanitizeDelib, nbSanitizeVote, nbSanitizeRequest,
    nbIsMilanName, nbPixieQuery };
}
