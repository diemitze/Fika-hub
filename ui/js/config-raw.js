import { $, state } from "./core.js";
import { esc, toast } from "./helpers.js";
import { cfgTextChanged, updateGutter } from "./configs.js";

// ---- raw view: highlighting, error line, find, format ----
const LINE_H = 20;
export const isJsonFile = () => /\.(json|jsonc|json5)$/i.test(state.cfg.open || "");
const isIniFile = () => /\.(cfg|ini|conf|properties|toml)$/i.test(state.cfg.open || "");

// null when the text isn't plain JSON (comments, errors), since the form would rewrite it
export function plainJson(text) {
  if (!isJsonFile()) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}
// Number keys get reordered, duplicate keys merged and huge integers rounded by JSON.parse, so the form stays off for those.
// 1.0 vs 1 is fine, it's the same value to the mod.
const canon = (t) =>
  t.replace(/("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\s+/g, (m, str, num) =>
    str ? str : num ? (/^-?\d+$/.test(num) && !Number.isSafeInteger(Number(num)) ? "#BIG" + num : String(Number(num))) : "",
  );
export function roundTrips(text, v) {
  return canon(text) === JSON.stringify(v);
}

const JSON_TOK =
  /("(?:\\.|[^"\\\n])*")(\s*:)?|(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;
function hlJson(t) {
  let out = "",
    last = 0,
    m;
  JSON_TOK.lastIndex = 0;
  while ((m = JSON_TOK.exec(t))) {
    out += esc(t.slice(last, m.index));
    if (m[1]) out += `<span class="${m[2] ? "k" : "s"}">${esc(m[1])}</span>` + (m[2] ? `<span class="p">${esc(m[2])}</span>` : "");
    else if (m[3]) out += `<span class="c">${esc(m[3])}</span>`;
    else if (m[4]) out += `<span class="n">${m[4]}</span>`;
    else if (m[5]) out += `<span class="b">${m[5]}</span>`;
    else out += `<span class="p">${esc(m[6])}</span>`;
    last = JSON_TOK.lastIndex;
  }
  return out + esc(t.slice(last));
}
function hlIni(t) {
  return t
    .split("\n")
    .map((l) => {
      if (/^\s*[#;]/.test(l)) return `<span class="c">${esc(l)}</span>`;
      if (/^\s*\[.*\]\s*$/.test(l)) return `<span class="sec">${esc(l)}</span>`;
      const m = l.match(/^(\s*[^=:\n]+?)(\s*[=:]\s*)(.*)$/);
      if (!m) return esc(l);
      const v = /^(true|false)$/i.test(m[3].trim()) ? "b" : /^-?[\d.]+$/.test(m[3].trim()) ? "n" : "s";
      return `<span class="k">${esc(m[1])}</span><span class="p">${esc(m[2])}</span><span class="${v}">${esc(m[3])}</span>`;
    })
    .join("\n");
}
let hlT;
export function scheduleHl() {
  clearTimeout(hlT);
  hlT = setTimeout(paintHl, 40);
}
export function paintHl() {
  if (state.cfgView !== "raw") return;
  const t = $("cfgText").value;
  // past ~600 KB the colouring costs more than it helps
  const html = t.length > 600000 ? esc(t) : isJsonFile() ? hlJson(t) : isIniFile() ? hlIni(t) : esc(t);
  $("cfgHl").innerHTML = html + "\n\n";
  syncScroll();
}
export function syncScroll() {
  const ta = $("cfgText");
  $("cfgHl").scrollTop = ta.scrollTop;
  $("cfgHl").scrollLeft = ta.scrollLeft;
  $("cfgGutter").scrollTop = ta.scrollTop;
  placeBand("cfgErrBand", state.cfg.errLine);
  placeBand("cfgFindBand", state.cfg.findLine);
}
function placeBand(id, line) {
  const el = $(id);
  el.hidden = !line || state.cfgView !== "raw";
  if (line) el.style.transform = `translateY(${12 + (line - 1) * LINE_H - $("cfgText").scrollTop}px)`;
}
export function setErrLine(n) {
  if (state.cfg.errLine === n) return;
  state.cfg.errLine = n;
  updateGutter();
  syncScroll();
}
function scrollToLine(line) {
  const ta = $("cfgText");
  const y = (line - 1) * LINE_H;
  if (y < ta.scrollTop || y > ta.scrollTop + ta.clientHeight - 60) ta.scrollTop = Math.max(0, y - ta.clientHeight / 3);
  syncScroll();
}
const lineOf = (t, i) => t.slice(0, i).split("\n").length;

// "bots › bosses › 2" for wherever the caret sits
function crumbAt(t, pos) {
  const stack = [];
  let i = 0,
    pendingKey = null;
  while (i < pos) {
    const c = t[i];
    if (c === '"') {
      let j = i + 1;
      while (j < t.length && t[j] !== '"') j += t[j] === "\\" ? 2 : 1;
      const str = t.slice(i + 1, j);
      let k = j + 1;
      while (k < t.length && /\s/.test(t[k])) k++;
      if (t[k] === ":" && stack.length && stack[stack.length - 1].obj) stack[stack.length - 1].key = str;
      i = j + 1;
      continue;
    }
    if (c === "/" && t[i + 1] === "/") {
      while (i < pos && t[i] !== "\n") i++;
      continue;
    }
    if (c === "{") stack.push({ obj: true, key: null });
    else if (c === "[") stack.push({ obj: false, idx: 0 });
    else if (c === "}" || c === "]") stack.pop();
    else if (c === "," && stack.length && !stack[stack.length - 1].obj) stack[stack.length - 1].idx++;
    i++;
  }
  return stack
    .map((f) => (f.obj ? f.key : String(f.idx)))
    .filter((x) => x != null)
    .join(" › ");
}
let crumbT;
export function updatePos() {
  clearTimeout(crumbT);
  crumbT = setTimeout(() => {
    const ta = $("cfgText"),
      t = ta.value,
      p = ta.selectionStart;
    const before = t.slice(0, p).split("\n");
    $("cfgPos").textContent =
      state.cfg.open && state.cfgView === "raw" ? `Ln ${before.length}, Col ${before[before.length - 1].length + 1}` : "";
    $("cfgCrumb").textContent = state.cfg.open && state.cfgView === "raw" && isJsonFile() && t.length < 600000 ? crumbAt(t, p) : "";
  }, 60);
}
["keyup", "click", "select"].forEach((ev) => $("cfgText").addEventListener(ev, updatePos));

$("cfgFormat").onclick = () => {
  const t = $("cfgText").value;
  let v;
  try {
    v = JSON.parse(t);
  } catch {
    return toast(state.cfg.errLine ? `Fix line ${state.cfg.errLine} first` : "This file has comments, so Format would remove them", true);
  }
  if (!roundTrips(t, v)) return toast("Format would reorder keys or rewrite numbers in this file, so it's off here", true);
  const out = JSON.stringify(v, null, indentOf(t)) + (t.endsWith("\n") ? "\n" : "");
  if (out === t) return toast("Already formatted");
  $("cfgText").value = out;
  cfgTextChanged(false);
  toast("Formatted");
};
export function indentOf(t) {
  const m = t.match(/\n([ \t]+)["{[\]}]/);
  if (!m) return 4;
  return m[1].includes("\t") ? "\t" : Math.min(m[1].length, 8);
}

function runFind(step) {
  const q = $("cfgFind").value.toLowerCase();
  const t = $("cfgText").value,
    low = t.toLowerCase();
  if (!q) {
    state.cfg.findLine = null;
    $("cfgFindCount").textContent = "";
    return syncScroll();
  }
  const hits = [];
  for (let i = low.indexOf(q); i !== -1 && hits.length < 5000; i = low.indexOf(q, i + q.length)) hits.push(i);
  if (!hits.length) {
    state.cfg.findLine = null;
    $("cfgFindCount").textContent = "No matches";
    return syncScroll();
  }
  const ta = $("cfgText");
  const from = step ? ta.selectionStart + (step > 0 ? 1 : -1) : ta.selectionStart;
  let n = step < 0 ? hits.findLastIndex((h) => h < from) : hits.findIndex((h) => h >= from);
  if (n === -1) n = step < 0 ? hits.length - 1 : 0;
  ta.setSelectionRange(hits[n], hits[n] + q.length);
  state.cfg.findLine = lineOf(t, hits[n]);
  $("cfgFindCount").textContent = `${n + 1} of ${hits.length}`;
  scrollToLine(state.cfg.findLine);
}
$("cfgFind").oninput = () => runFind(0);
$("cfgFind").onkeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    runFind(e.shiftKey ? -1 : 1);
  }
  if (e.key === "Escape") {
    const ta = $("cfgText");
    ta.focus();
    state.cfg.findLine = null;
    syncScroll();
  }
};
