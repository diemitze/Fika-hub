import { $, $$, STREAM_NAMES, invoke, state } from "./core.js";
import { call, esc, toast } from "./helpers.js";
import { plural } from "./launch.js";
import { saveUi } from "./boot.js";
import { addIssue, refreshIssuesSoon, renderIssues } from "./issues.js";
import { addLine, foldRepeat, isError, rawText, survivor } from "./logparse.js";

// ============================ console ============================

const RUN_MARK = "[Fika Hub] New run: ";
const CONTEXT = 3;
const CAP = 6000;

// Turns a server output line into a short "what is it doing" label, or null to keep the last one.
function phaseOf(text) {
  let t = text.replace(/^\[\d{4}-[^\]]*\]/, "").replace(/^\[(information|warning|error|debug|trace|critical|fatal)\]/i, "");
  let ns = null;
  const m = t.match(/^\[([\w.]+)\]\s*/);
  if (m && m[1].includes(".")) {
    ns = m[1];
    t = t.slice(m[0].length);
  }
  t = t.trim();
  let x;
  if (!t || /^[│┌└─]/.test(t) || ns?.includes("Watermark")) return null;
  if ((x = t.match(/ModLoader: loading: (\d+)/))) return `Loading ${x[1]} mods`;
  if (/^Mod: /.test(t)) return "Checking mods";
  if (/Importing database/i.test(t)) return "Importing database";
  if (/Database import (finished|took)/i.test(t)) return "Database ready";
  if (/executing startup callbacks/i.test(t)) return "Starting up mods";
  if (ns?.startsWith("SPTarkov.Server.Core.Services.Hosted")) return "Almost ready";
  if ((x = t.match(/^\[([^\]]{2,30})\]/))) return "Loading " + x[1].replace(/^Manimal-/, "");
  if (ns && !ns.startsWith("SPTarkov")) return "Loading " + ns.split(".")[0].replace(/^_/, "");
  return null;
}

export function fmtLeft(s) {
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

export function resetRuns(i) {
  state.runs[i] = [{ id: 0, label: "Before launch", time: null }];
  state.issues[i] = new Map();
  state.logOpen[i] = null;
  state.runView[i] = "current";
}
export const curRun = (i) => state.runs[i][state.runs[i].length - 1].id;

let logsBusy = false;
export async function pollLogs() {
  // a slow tick would otherwise re-request the same seq and append lines twice
  if (logsBusy) return;
  logsBusy = true;
  try {
    await pollLogsOnce();
  } finally {
    logsBusy = false;
  }
}

async function pollLogsOnce() {
  for (let i = 0; i < 3; i++) {
    let c;
    try {
      c = await invoke("logs_since", { stream: i, after: state.logSeq[i] });
    } catch {
      continue;
    }
    if (c.reset) {
      // falling behind the ring buffer only leaves a gap, anything else is a cleared log
      const behind = c.lines.length && c.lines[0][0] > state.logSeq[i];
      if (!behind) {
        state.logs[i] = [];
        state.logErr[i] = 0;
        state.logSeen[i] = 0;
        state.logBad[i] = state.badSeen[i] = 0;
        resetRuns(i);
      }
      if (i === state.stream && state.page === "console") {
        renderRuns();
        renderLog(true);
      }
    }
    if (!c.lines.length) {
      // nothing followed the last entry, so it's complete
      settle(i);
      continue;
    }
    state.logSeq[i] = c.lines[c.lines.length - 1][0];
    let newRun = false,
      redraw = Infinity;
    // the last entry on screen can still gain lines or a repeat, so it's drawn again
    const from = state.logs[i].at(-1)?.id ?? 0;
    for (const [, text] of c.lines) {
      if (text.startsWith(RUN_MARK)) {
        // each run gets its own error count, so a restarted headless starts clean
        settle(i);
        state.runs[i].push({ id: curRun(i) + 1, label: text.slice(RUN_MARK.length), time: new Date() });
        state.logErr[i] = state.logSeen[i] = 0;
        state.logBad[i] = state.badSeen[i] = 0;
        if (i === 0) state.bootPhase = null;
        newRun = true;
      }
      if (i === 0) state.bootPhase = phaseOf(text) || state.bootPhase;
      const before = state.logOpen[i];
      const e = addLine(state.logs[i], text, curRun(i));
      if (!e) continue;
      state.logOpen[i] = null;
      count(i, before);
      const kept = foldRepeat(state.logs[i]);
      if (kept) redraw = Math.min(redraw, kept.id);
      state.logOpen[i] = e;
    }
    if (state.logs[i].length > CAP) state.logs[i].splice(0, state.logs[i].length - CAP);
    if (i === state.stream && state.page === "console") {
      if (newRun) {
        renderRuns();
        renderLog(false);
      } else if (state.level === "context") rebuildContextSoon();
      else appendLog(Math.min(from, redraw));
    }
  }
  if (state.page === "console") {
    state.logSeen[state.stream] = state.logErr[state.stream];
    state.badSeen[state.stream] = state.logBad[state.stream];
  }
  updateBadges();
  refreshIssuesSoon();
}

function count(i, e) {
  const kind = e && addIssue(i, e);
  if (kind) state.logErr[i]++;
  if (kind === "crash" || kind === "fatal") state.logBad[i]++;
}

// an entry is judged once its stack trace is in
function settle(i) {
  const e = state.logOpen[i];
  state.logOpen[i] = null;
  count(i, e);
}

export function updateBadges() {
  let total = 0;
  $$(".tab").forEach((t) => {
    const i = +t.dataset.stream;
    const badge = t.querySelector(".tab-err");
    const shown = state.logErr[i];
    badge.hidden = shown === 0;
    badge.textContent = shown > 999 ? "999+" : shown;
    badge.title = state.logBad[i] ? "Something crashed or failed in this run" : "Different problems in the current run";
    badge.classList.toggle("bad", state.logBad[i] > 0);
    if (state.page !== "console" || i !== state.stream) total += Math.max(0, state.logBad[i] - state.badSeen[i]);
  });
  $("badgeConsole").hidden = total === 0;
  $("badgeConsole").textContent = total > 99 ? "99+" : total;
}

export function inRun(l) {
  const v = state.runView[state.stream];
  if (v === "all") return true;
  return l.run === (v === "current" ? curRun(state.stream) : +v);
}

const quiet = (l) => $("logNoise").checked && (l.request || l.noise);
const loud = (l) => isError(l) || !!l.noise;
const matches = (l, q) => !q || l.text.toLowerCase().includes(q) || l.more.some((x) => x.toLowerCase().includes(q));

function visible(l) {
  if (!inRun(l) || quiet(l)) return false;
  if (state.level === "error" && !loud(l)) return false;
  if (state.level === "warn" && !loud(l) && l.lvl !== "warn") return false;
  return matches(l, $("logSearch").value.trim().toLowerCase());
}

// "Errors + context" needs neighbours, so it filters the whole list instead of line by line
function shownLines() {
  const all = state.logs[state.stream];
  if (state.level !== "context") return all.filter(visible);
  const base = all.filter((l) => inRun(l) && !quiet(l));
  const q = $("logSearch").value.trim().toLowerCase();
  const keep = new Set();
  base.forEach((l, i) => {
    if (loud(l) && matches(l, q)) for (let k = i - CONTEXT; k <= i + CONTEXT; k++) keep.add(k);
  });
  const out = [];
  let last = -1;
  for (const i of [...keep].sort((x, y) => x - y)) {
    if (i < 0 || i >= base.length) continue;
    if (last >= 0 && i > last + 1) out.push({ text: "", lvl: "gap" });
    out.push(base[i]);
    last = i;
  }
  return out;
}

// loopback and 0.0.0.0 stay readable, any other address or 24 character id is masked
const MASK_RE = /\b(?!(?:127\.0\.0\.1|0\.0\.0\.0)\b)(?:\d{1,3}\.){3}\d{1,3}\b|(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/gi;
export const maskText = (t) => ($("logMask").checked ? t.replace(MASK_RE, "[hidden]") : t);

// match the raw text and escape each piece, so searching "amp" can't land inside an entity
function marked(raw, q) {
  const text = maskText(raw);
  if (!q) return esc(text);
  return text
    .split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"))
    .map((part, k) => (k % 2 ? `<mark>${esc(part)}</mark>` : esc(part)))
    .join("");
}

function lineHtml(l) {
  if (l.lvl === "gap") return `<div class="ln gap"></div>`;
  const q = $("logSearch").value.trim();
  const more = l.more.join("\n").trimEnd();
  const n = more ? more.split("\n").length : 0;
  const isBad = l.lvl === "error" || l.lvl === "fatal" || l.lvl === "warn";
  // a stack trace stays folded until it's clicked or searched for
  const open = !isBad || l.open || (q && more.toLowerCase().includes(q.toLowerCase()));
  const cls = l.text.startsWith(RUN_MARK) ? "mine run" : l.noise ? "noise" : l.lvl === "fatal" ? "error fatal" : l.lvl;
  const time = l.time ? `<span class="ts">${l.lastTime || l.time}</span>` : "";
  const src = l.src ? `<span class="src" title="${esc(l.src)}">${marked(l.src, q)}</span>` : "";
  const tags =
    (l.n > 1 ? `<span class="rep" title="Logged ${l.n} times in a row">×${l.n}</span>` : "") +
    (n && isBad ? `<span class="fold">${open ? "Hide" : `+${plural(n, "line")}`}</span>` : "");
  return `<div class="ln ${cls}${n && isBad ? " folds" : ""}" data-id="${l.id}">${time}${src}${tags}${marked(l.msg, q) || " "}${n && open ? `<div class="trace">${marked(more, q)}</div>` : ""}</div>`;
}

// context view can't append, so it's rebuilt at most every couple of seconds
let logHtml,
  builtAt = 0,
  contextT = 0;
function rebuildContextSoon() {
  contextT ||= setTimeout(
    () => {
      contextT = 0;
      if (state.page === "console" && state.level === "context") renderLog(false);
    },
    Math.max(0, builtAt + 2000 - Date.now()),
  );
}

export function renderLog(scrollEnd) {
  const view = $("logView");
  const atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 40;
  const top = view.scrollTop;
  const lines = shownLines().slice(-4000);
  const total = state.logs[state.stream].filter(inRun).length;
  const html = lines.length ? lines.map(lineHtml).join("") : `<div class="log-empty">${total ? "No lines match." : emptyText()}</div>`;
  $("logStats").textContent = `${lines.filter((l) => l.lvl !== "gap").length} of ${total} entries`;
  builtAt = Date.now();
  if (scrollEnd || html !== logHtml) {
    view.innerHTML = logHtml = html;
    if (scrollEnd || ($("logFollow").checked && atEnd)) view.scrollTop = view.scrollHeight;
    else {
      view.scrollTop = top;
      if (!atEnd) $("logJump").hidden = false;
    }
  }
  renderIssues();
}

function emptyText() {
  if (!["current", "all"].includes(state.runView[state.stream])) return "Nothing logged in that run.";
  return [
    "Server output shows up here once it's launched from Fika Hub.",
    "Headless BepInEx log. Waiting for new lines.",
    "Your game's BepInEx log. Waiting for new lines.",
  ][state.stream];
}

// draws everything from that entry on again, the rest of the view stays
function appendLog(from) {
  const view = $("logView");
  const all = state.logs[state.stream];
  let k = all.length;
  while (k > 0 && all[k - 1].id >= from) k--;
  const show = all.slice(k).filter(visible);
  if (!show.length) return;
  if (view.querySelector(".log-empty")) view.innerHTML = "";
  const atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 40;
  while (view.lastElementChild && +view.lastElementChild.dataset.id >= from) view.lastElementChild.remove();
  view.insertAdjacentHTML("beforeend", show.map(lineHtml).join(""));
  logHtml = null;
  while (view.childElementCount > 4000) view.firstElementChild.remove();
  $("logStats").textContent = `${view.childElementCount} of ${all.filter(inRun).length} entries`;
  if ($("logFollow").checked && atEnd) view.scrollTop = view.scrollHeight;
  else if (!atEnd) $("logJump").hidden = false;
}

export function renderRuns() {
  const i = state.stream;
  const hhmm = (d) => d.toTimeString().slice(0, 5);
  const opts = [`<option value="current">Current run</option>`];
  // newest first; the current run is already the top option
  for (const r of state.runs[i].slice(0, -1).reverse()) {
    if (!state.issues[i].has(r.id) && !state.logs[i].some((l) => l.run === r.id)) continue;
    opts.push(`<option value="${r.id}">${r.time ? `Run ${r.id} · ${hhmm(r.time)}` : esc(r.label)}</option>`);
  }
  opts.push(`<option value="all">All runs</option>`);
  const sel = $("logRun");
  sel.innerHTML = opts.join("");
  sel.value = [...sel.options].some((o) => o.value === String(state.runView[i])) ? String(state.runView[i]) : "current";
  state.runView[i] = sel.value;
  sel.disabled = opts.length <= 2;
}

export function setStream(i) {
  state.stream = i;
  saveUi();
  $$(".tab").forEach((t) => t.classList.toggle("active", +t.dataset.stream === i));
  state.logSeen[i] = state.logErr[i];
  state.badSeen[i] = state.logBad[i];
  renderRuns();
  renderLog(true);
  updateBadges();
}
$$(".tab").forEach((t) => (t.onclick = () => setStream(+t.dataset.stream)));
function setLevel(level) {
  state.level = level;
  saveUi();
  $$("#levelSeg button").forEach((x) => x.classList.toggle("on", x.dataset.level === level));
}
$$("#levelSeg button").forEach(
  (b) =>
    (b.onclick = () => {
      setLevel(b.dataset.level);
      renderLog(true);
    }),
);
$("logRun").onchange = () => {
  state.runView[state.stream] = $("logRun").value;
  renderLog(true);
};
$("logNoise").onchange = () => renderLog(true);
$("logMask").onchange = () => renderLog(true);
let searchT;
$("logSearch").oninput = () => {
  clearTimeout(searchT);
  searchT = setTimeout(() => renderLog(true), 120);
};
$("logWrap").onchange = () => $("logView").classList.toggle("wrap", $("logWrap").checked);
$("logView").onclick = (e) => {
  const row = e.target.closest(".ln.folds");
  if (!row || String(getSelection())) return;
  const l = state.logs[state.stream].find((x) => x.id === +row.dataset.id);
  if (!l) return;
  l.open = !l.open;
  row.outerHTML = lineHtml(l);
  logHtml = null;
};

/** Scrolls to an entry from the issues list, lifting any filter that hides it. */
export function revealEntry(entry) {
  const l = survivor(entry);
  if (!state.logs[state.stream].includes(l)) return toast("That part of the log is gone by now", true);
  $("logSearch").value = "";
  if (state.level !== "context") setLevel("all");
  if (l.noise) $("logNoise").checked = false;
  if (!inRun(l)) {
    state.runView[state.stream] = "all";
    renderRuns();
  }
  l.open = true;
  renderLog(false);
  flash($("logView").querySelector(`[data-id="${l.id}"]`));
}

function flash(row) {
  if (!row) return;
  const view = $("logView");
  view.scrollTop = row.offsetTop - view.clientHeight / 3;
  $$("#logView .ln.hit").forEach((x) => x.classList.remove("hit"));
  row.classList.add("hit");
}

// steps through the errors on screen, starting from the last one visited
export function stepError(dir) {
  const rows = $$("#logView .ln.error");
  if (!rows.length) return toast("No errors in view");
  const cur = rows.findIndex((r) => r.classList.contains("hit"));
  flash(rows[cur < 0 ? (dir > 0 ? 0 : rows.length - 1) : (cur + dir + rows.length) % rows.length]);
}
$("errPrev").onclick = () => stepError(-1);
$("errNext").onclick = () => stepError(1);
$("logView").onscroll = () => {
  const v = $("logView");
  if (v.scrollHeight - v.scrollTop - v.clientHeight < 40) $("logJump").hidden = true;
};
$("logJump").onclick = () => {
  $("logView").scrollTop = $("logView").scrollHeight;
  $("logJump").hidden = true;
};
$("logCopy").onclick = async () => {
  const t = shownLines()
    .filter((l) => l.lvl !== "gap")
    .map((l) => maskText(rawText(l)))
    .join("\n");
  if (!t) return toast("Nothing to copy");
  try {
    await navigator.clipboard.writeText(t);
    toast("Copied what's shown");
  } catch {
    toast("Clipboard unavailable", true);
  }
};
$("logSave").onclick = async () => {
  // the whole stream, filters don't apply; addresses and ids follow the Hide IPs and IDs switch
  const t = state.logs[state.stream].map((l) => maskText(rawText(l))).join("\n");
  if (!t) return toast("Nothing to save");
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  if (await call("save_text", { name: `${STREAM_NAMES[state.stream]}-${stamp}.log`, text: t }).catch(() => false)) toast("Saved the log");
};
$("logClear").onclick = () => {
  invoke("clear_logs", { stream: state.stream });
  state.logs[state.stream] = [];
  state.logErr[state.stream] = state.logSeen[state.stream] = 0;
  state.logBad[state.stream] = state.badSeen[state.stream] = 0;
  resetRuns(state.stream);
  renderRuns();
  renderLog(true);
  updateBadges();
};
$("logOpen").onclick = () => call("open_folder", { which: ["host", "headless-log", "game-log"][state.stream] }).catch(() => {});
