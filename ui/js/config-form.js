import { $, $$, state } from "./core.js";
import { esc } from "./helpers.js";
import { saveUi } from "./boot.js";
import { plural } from "./launch.js";
import { cfgTextChanged } from "./configs.js";
import { indentOf, isJsonFile, paintHl, plainJson, roundTrips, updatePos } from "./config-raw.js";

// ---- form view ----
const getAt = (o, path) => path.reduce((v, k) => (v == null ? undefined : v[k]), o);
function setAt(o, path, val) {
  getAt(o, path.slice(0, -1))[path[path.length - 1]] = val;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isPrimArr = (v) => Array.isArray(v) && v.every((x) => x === null || typeof x !== "object");

function formCommit() {
  const t = $("cfgText").value;
  const out = JSON.stringify(state.cfg.model, null, indentOf(state.cfg.original)) + (state.cfg.original.endsWith("\n") ? "\n" : "");
  if (out !== t) {
    $("cfgText").value = out;
    cfgTextChanged(true);
  }
}

function countChanges(a, b) {
  if (a && b && typeof a === "object" && typeof b === "object" && !isPrimArr(a)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    let n = 0;
    keys.forEach((k) => (n += countChanges(a[k], b[k])));
    return n;
  }
  return same(a, b) ? 0 : 1;
}
export function paintChanges() {
  if (!state.cfg.model || !state.cfg.base) {
    $("cfgChanges").textContent = "";
    return;
  }
  const n = countChanges(state.cfg.base, state.cfg.model);
  $("cfgChanges").textContent = n ? plural(n, "change") + " not saved" : "";
}

export function renderForm() {
  const box = $("cfgForm");
  if (!state.cfg.open) {
    box.innerHTML = `<div class="empty">Pick a config on the left.</div>`;
    return;
  }
  const text = $("cfgText").value;
  const parsed = state.cfg.readOnly ? null : plainJson(text);
  const lossy = parsed && !roundTrips(text, parsed);
  const model = lossy ? null : parsed;
  state.cfg.model = model;
  $("cfgKeySearch").disabled = !model;
  if (!model) {
    const why = state.cfg.readOnly
      ? ["This file is read-only here.", state.cfg.readOnly]
      : lossy
        ? [
            "This file has to stay as written.",
            "It has number keys, repeated keys or very large numbers that the form would reorder or round, so it's edited as text.",
          ]
        : !isJsonFile()
          ? ["Form view is for JSON files.", "This one is edited as text."]
          : state.cfg.errLine
            ? [`The JSON has an error on line ${state.cfg.errLine}.`, "Fix it in Raw, then come back."]
            : ["This file has comments.", "The form would strip them on save, so it's edited as text."];
    box.innerHTML = `<div class="f-msg"><b>${esc(why[0])}</b><span>${esc(why[1])}</span><button class="ghost sm" id="fToRaw">Open in Raw</button></div>`;
    $("fToRaw").onclick = () => setCfgView("raw");
    paintChanges();
    return;
  }
  const q = $("cfgKeySearch").value.trim().toLowerCase();
  box.innerHTML = "";
  if (q) {
    const hits = [];
    walkLeaves(model, [], (path) => {
      if (path.join(".").toLowerCase().includes(q)) hits.push(path);
    });
    hits.slice(0, 300).forEach((p) => box.append(fRow(p, p.join(" › "), 0)));
    if (!hits.length) box.innerHTML = `<div class="empty">No keys match.</div>`;
    else if (hits.length > 300)
      box.insertAdjacentHTML("beforeend", `<div class="f-hint">Showing 300 of ${hits.length}. Narrow the search.</div>`);
  } else {
    box.append(fChildren([], 0));
  }
  paintChanges();
}
function walkLeaves(v, path, fn) {
  if (v && typeof v === "object" && !isPrimArr(v))
    for (const k of Object.keys(v)) walkLeaves(v[k], [...path, Array.isArray(v) ? +k : k], fn);
  else if (path.length) fn(path);
}

function fChildren(path, depth) {
  const v = path.length ? getAt(state.cfg.model, path) : state.cfg.model;
  const frag = document.createDocumentFragment();
  const keys = Object.keys(v);
  // big configs open collapsed so the page stays quick
  const openByDefault = keys.length <= 40 && depth < 2;
  for (const k of keys) {
    const p = [...path, Array.isArray(v) ? +k : k];
    const child = v[k];
    const label = Array.isArray(v) ? `#${+k + 1}` : k;
    if (child && typeof child === "object" && !isPrimArr(child)) frag.append(fSection(p, label, depth, openByDefault));
    else frag.append(fRow(p, label, depth));
  }
  if (!keys.length) frag.append(Object.assign(document.createElement("div"), { className: "f-hint", textContent: "Empty" }));
  return frag;
}
function fSection(path, label, depth, openByDefault) {
  const key = JSON.stringify(path);
  const v = getAt(state.cfg.model, path);
  const sec = document.createElement("div");
  sec.className = "f-sec";
  const n = Object.keys(v).length;
  sec.innerHTML = `<button style="padding-left:${18 + depth * 18}px"><i>›</i><span></span><small>${Array.isArray(v) ? plural(n, "item") : plural(n, "key")}</small></button>`;
  sec.querySelector("span").textContent = label;
  const isOpen = () => (openByDefault ? !state.cfg.collapsed.has(key) : state.cfg.collapsed.has("+" + key));
  const paint = () => {
    sec.classList.toggle("open", isOpen());
    sec.querySelector("div")?.remove();
    if (isOpen()) {
      const body = document.createElement("div");
      body.append(fChildren(path, depth + 1));
      sec.append(body);
    }
  };
  sec.firstChild.onclick = () => {
    const k = openByDefault ? key : "+" + key;
    state.cfg.collapsed.has(k) ? state.cfg.collapsed.delete(k) : state.cfg.collapsed.add(k);
    paint();
  };
  paint();
  return sec;
}

function fRow(path, label, depth) {
  const row = document.createElement("div");
  row.className = "f-row";
  row.style.paddingLeft = 18 + depth * 18 + "px";
  const lab = document.createElement("label");
  lab.innerHTML = `<span></span><i class="f-chg" hidden>changed</i>`;
  lab.firstChild.textContent = label;
  lab.title = path.join(" › ");
  row.append(lab);
  const v = getAt(state.cfg.model, path);
  const markChg = () =>
    (lab.querySelector(".f-chg").hidden = !state.cfg.base || same(getAt(state.cfg.base, path), getAt(state.cfg.model, path)));
  const set = (val) => {
    setAt(state.cfg.model, path, val);
    markChg();
    formCommit();
  };

  if (typeof v === "boolean") {
    row.insertAdjacentHTML("beforeend", `<label class="toggle"><input type="checkbox" ${v ? "checked" : ""}><span></span></label>`);
    row.querySelector("input").onchange = (e) => set(e.target.checked);
  } else if (typeof v === "number") {
    const inp = Object.assign(document.createElement("input"), { className: "f-in num", value: String(v), spellcheck: false });
    inp.oninput = () => {
      const n = inp.value.trim() === "" ? NaN : Number(inp.value);
      inp.classList.toggle("bad", !Number.isFinite(n));
      if (Number.isFinite(n)) set(n);
    };
    inp.onblur = () => {
      inp.value = String(getAt(state.cfg.model, path));
      inp.classList.remove("bad");
    };
    row.append(inp);
  } else if (typeof v === "string") {
    const inp = Object.assign(document.createElement("input"), { className: "f-in", value: v, spellcheck: false });
    inp.oninput = () => set(inp.value);
    row.append(inp);
  } else if (v === null) {
    row.insertAdjacentHTML("beforeend", `<span class="f-null">null</span>`);
  } else if (Array.isArray(v)) {
    row.append(fChips(path, set));
  }
  markChg();
  return row;
}
function fChips(path, set) {
  const box = document.createElement("div");
  box.className = "f-chips";
  const paint = () => {
    const arr = getAt(state.cfg.model, path);
    box.innerHTML =
      arr.map((x, i) => `<span class="f-chip"><span></span><button data-i="${i}" title="Remove">×</button></span>`).join("") +
      `<input class="f-add" placeholder="+ add" spellcheck="false">`;
    box.querySelectorAll(".f-chip > span").forEach((el, i) => (el.textContent = JSON.stringify(arr[i]).replace(/^"|"$/g, "")));
    box.querySelectorAll("[data-i]").forEach(
      (b) =>
        (b.onclick = () => {
          set(arr.filter((_, i) => i !== +b.dataset.i));
          paint();
        }),
    );
    const add = box.querySelector(".f-add");
    add.onkeydown = (e) => {
      if (e.key !== "Enter" || !add.value.trim()) return;
      const raw = add.value.trim();
      // keep the list's type: numbers stay numbers, true/false stay booleans
      const first = arr.find((x) => x !== null);
      const kind = first === undefined ? null : typeof first;
      let val;
      if (kind === "number") val = Number.isFinite(Number(raw)) ? Number(raw) : undefined;
      else if (kind === "boolean") val = /^(true|false)$/i.test(raw) ? raw.toLowerCase() === "true" : undefined;
      else if (kind === "string") val = raw;
      else {
        try {
          val = JSON.parse(raw);
          if (val !== null && typeof val === "object") val = raw;
        } catch {
          val = raw;
        }
      }
      if (val === undefined) {
        add.classList.add("bad");
        return;
      }
      set([...arr, val]);
      paint();
      box.querySelector(".f-add").focus();
    };
  };
  paint();
  return box;
}
let keyT;
$("cfgKeySearch").oninput = () => {
  clearTimeout(keyT);
  keyT = setTimeout(renderForm, 150);
};

// ---- view switch ----
state.cfgView = "form";
export function setCfgView(v) {
  state.cfgView = v;
  $$("#cfgView button").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
  $("cfgRaw").hidden = v !== "raw";
  $("cfgRawBar").hidden = v !== "raw";
  $("cfgForm").hidden = v !== "form";
  $("cfgFormBar").hidden = v !== "form";
  cfgRefresh();
  saveUi();
}
export function cfgRefresh() {
  if (state.cfgView === "form") renderForm();
  else {
    paintHl();
    updatePos();
  }
  updatePos();
}
$$("#cfgView button").forEach((b) => (b.onclick = () => setCfgView(b.dataset.view)));
