import { $, $$, invoke, state } from "./core.js";
import { call, confirmBox, esc, setHtml, toast } from "./helpers.js";
import { saveUi } from "./boot.js";
import { saveSettings } from "./settings.js";
import { plainJson, scheduleHl, setErrLine, syncScroll } from "./config-raw.js";
import { cfgRefresh, paintChanges, renderForm } from "./config-form.js";

// ============================ configs ============================

export async function loadConfigRoots() {
  const roots = await invoke("config_roots");
  state.cfg.scanned = true;
  $("cfgRoots").innerHTML = roots
    .map((r) => `<button data-root="${r.key}" ${r.exists ? "" : "disabled"} title="${esc(r.path)}">${esc(r.label)}</button>`)
    .join("");
  $$("#cfgRoots button").forEach((b) => (b.onclick = () => selectRoot(b.dataset.root)));
  const first = roots.find((r) => r.exists && r.key === state.cfg.root) || roots.find((r) => r.exists);
  if (first) selectRoot(first.key);
}

let scanSeq = 0;
async function selectRoot(key) {
  if (!(await leaveDirty())) return;
  state.cfg.root = key;
  saveUi();
  $$("#cfgRoots button").forEach((b) => b.classList.toggle("on", b.dataset.root === key));
  setHtml($("cfgList"), `<div class="empty">Scanning…</div>`);
  const seq = ++scanSeq;
  const entries = await invoke("config_list", { root: key, all: $("cfgAll").checked }).catch(() => []);
  if (seq !== scanSeq) return;
  state.cfg.entries = entries;
  renderCfgList();
}

const cfgKey = (rel, root = state.cfg.root) => root + "|" + rel;
const isPinned = (rel) => (state.settings.pinnedConfigs || []).includes(cfgKey(rel));

function cfgItem(e, withGroup) {
  const ext = e.name.split(".").pop();
  const sel = state.cfg.open === e.rel && state.cfg.openRoot === state.cfg.root ? "sel" : "";
  const label = e.rel.includes("\\") ? e.rel.split("\\").slice(1).join("\\") : e.name;
  // outside its own group the mod folder is the useful part, so lead with it
  const text = withGroup && e.group ? `<em>${esc(e.group)}</em> ${esc(label)}` : esc(label);
  return `<div class="cfg-item ${sel}" data-rel="${esc(e.rel)}" title="${esc(e.rel)}" role="button" tabindex="0"><span>${text}</span>${isPinned(e.rel) ? '<b class="pin" title="Pinned">★</b>' : ""}<i>${esc(ext)}</i></div>`;
}

const CFG_SHOWN = 400;

function renderCfgList() {
  const q = $("cfgSearch").value.trim().toLowerCase();
  const list = state.cfg.entries.filter((e) => !q || (e.group + " " + e.rel).toLowerCase().includes(q));
  const byRel = new Map(state.cfg.entries.map((e) => [e.rel, e]));
  const pick = (keys) =>
    keys
      .filter((k) => k.startsWith(state.cfg.root + "|"))
      .map((k) => byRel.get(k.slice(state.cfg.root.length + 1)))
      .filter(Boolean);
  const pinned = q ? [] : pick(state.settings.pinnedConfigs || []);
  const recent = q
    ? []
    : pick(state.settings.recentConfigs || [])
        .filter((e) => !isPinned(e.rel))
        .slice(0, 5);

  // "every text file" on a big mod folder is thousands of rows (PBT alone ships ~5000)
  const groups = {};
  for (const e of list.slice(0, CFG_SHOWN)) (groups[e.group] ||= []).push(e);
  const more =
    list.length > CFG_SHOWN ? `<div class="empty">Showing ${CFG_SHOWN} of ${list.length} files. Search to find the rest.</div>` : "";
  const head = [
    ["Pinned", pinned],
    ["Recent", recent],
  ]
    .filter(([, items]) => items.length)
    .map(([g, items]) => `<div class="cfg-group quick-group"><b>${g}</b>${items.map((e) => cfgItem(e, true)).join("")}</div>`)
    .join("");
  const rows = list.length
    ? head +
      Object.entries(groups)
        .map(
          ([g, items]) => `<div class="cfg-group"><b title="${esc(g)}">${esc(g)}</b>${items.map((e) => cfgItem(e, false)).join("")}</div>`,
        )
        .join("") +
      more
    : `<div class="empty">${state.cfg.entries.length ? "No match." : "No config files found."}</div>`;
  setHtml($("cfgList"), rows);
  $$(".cfg-item").forEach((el) => (el.onclick = () => {
    // reopening the file being edited would reload it from disk
    if (el.dataset.rel === state.cfg.open && state.cfg.root === state.cfg.openRoot && isDirty()) return;
    openConfig(el.dataset.rel);
  }));
}

function renderPin() {
  const open = !!state.cfg.open;
  const on = open && (state.settings.pinnedConfigs || []).includes(cfgKey(state.cfg.open, state.cfg.openRoot));
  $("cfgPin").disabled = !open;
  $("cfgPin").classList.toggle("on", on);
  $("cfgPin").textContent = on ? "★ Pinned" : "☆ Pin";
}
$("cfgPin").onclick = () => {
  if (!state.cfg.open) return;
  const key = cfgKey(state.cfg.open, state.cfg.openRoot);
  const list = state.settings.pinnedConfigs || [];
  state.settings.pinnedConfigs = list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
  saveSettings();
  renderPin();
  renderCfgList();
};
$("cfgSearch").oninput = renderCfgList;
$("cfgAll").onchange = () => state.cfg.root && selectRoot(state.cfg.root);

export const isDirty = () => state.cfg.open && $("cfgText").value !== state.cfg.original;
export async function leaveDirty() {
  if (!isDirty()) return true;
  return confirmBox("Discard changes?", `You have unsaved edits in ${state.cfg.open.split("\\").pop()}.`, "Discard");
}

export async function openConfig(rel) {
  if (state.cfg.open !== rel && !(await leaveDirty())) return;
  const root = state.cfg.root;
  let doc;
  try {
    doc = await invoke("config_read", { root, rel });
  } catch (e) {
    return cfgStatus("bad", String(e));
  }
  state.cfg.open = rel;
  state.cfg.openRoot = root;
  const key = cfgKey(rel);
  state.settings.recentConfigs = [key, ...(state.settings.recentConfigs || []).filter((k) => k !== key)].slice(0, 12);
  saveSettings();
  renderPin();
  state.cfg.stamp = doc.stamp;
  state.cfg.crlf = doc.text.includes("\r\n") && !/(^|[^\r])\n/.test(doc.text);
  state.cfg.findLine = null;
  $("cfgFind").value = "";
  $("cfgFindCount").textContent = "";
  state.cfg.original = doc.text.replace(/\r\n?/g, "\n");
  const ta = $("cfgText");
  ta.value = state.cfg.original;
  ta.disabled = !!doc.readOnly;
  state.cfg.readOnly = doc.readOnly || null;
  ta.scrollTop = 0;
  $("cfgName").textContent = rel.split("\\").pop();
  $("cfgPath").textContent = rel;
  $("cfgOpenDir").disabled = false;
  state.cfg.errLine = null;
  $("cfgKeySearch").value = "";
  state.cfg.collapsed = new Set();
  state.cfg.base = plainJson(state.cfg.original);
  updateGutter();
  renderCfgList();
  if (doc.readOnly) cfgStatus("bad", doc.readOnly);
  else validateCfg();
  updateCfgButtons();
  cfgRefresh();
}

function cfgStatus(kind, text) {
  $("cfgStatus").className = "cfg-status " + kind;
  $("cfgStatusText").textContent = text;
}
function updateCfgButtons() {
  const d = isDirty();
  $("cfgSave").disabled = !d;
  $("cfgRevert").disabled = !d;
}
export function updateGutter() {
  const n = $("cfgText").value.split("\n").length;
  const err = state.cfg.errLine;
  let s = "";
  for (let i = 1; i <= n; i++) s += (i === err ? `<b>${i}</b>` : i) + "\n";
  $("cfgGutter").innerHTML = s + " \n";
}
let valT;
async function validateCfg() {
  if (!state.cfg.open) return;
  try {
    const msg = await invoke("config_validate", { rel: state.cfg.open, text: $("cfgText").value });
    cfgStatus(isDirty() ? "dirty" : "ok", (isDirty() ? "Unsaved · " : "") + msg);
    setErrLine(null);
  } catch (e) {
    const m = String(e).match(/line (\d+), column (\d+)/);
    cfgStatus(
      "bad",
      m
        ? `Line ${m[1]}: ${String(e)
            .replace(/^JSON error at line \d+, column \d+: /, "")
            .replace(/ at line \d+ column \d+$/, "")}`
        : String(e),
    );
    setErrLine(m ? +m[1] : null);
  }
}
$("cfgText").oninput = () => cfgTextChanged(false);
export function cfgTextChanged(fromForm) {
  updateGutter();
  updateCfgButtons();
  clearTimeout(valT);
  valT = setTimeout(validateCfg, 250);
  scheduleHl();
  if (!fromForm && state.cfgView === "form") renderForm();
  if (fromForm) paintChanges();
}
$("cfgText").onscroll = syncScroll;
$("cfgText").onkeydown = (e) => {
  if (e.key === "Tab") {
    e.preventDefault();
    const ta = e.target,
      s = ta.selectionStart;
    ta.setRangeText("    ", s, ta.selectionEnd, "end");
    ta.oninput();
  }
};
$("cfgRevert").onclick = () => {
  if (state.cfg.readOnly) return;
  $("cfgText").value = state.cfg.original;
  $("cfgText").oninput();
};
$("cfgOpenDir").onclick = () => call("open_folder", { which: state.cfg.openRoot + "|" + state.cfg.open }).catch(() => {});
export async function saveConfig() {
  if (!isDirty() || state.cfg.readOnly) return;
  try {
    const text = $("cfgText").value;
    state.cfg.stamp = await invoke("config_save", {
      root: state.cfg.openRoot,
      rel: state.cfg.open,
      text: state.cfg.crlf ? text.replace(/\n/g, "\r\n") : text,
      stamp: state.cfg.stamp,
    });
    state.cfg.original = text;
    state.cfg.base = plainJson(text);
    paintChanges();
    if (state.cfgView === "form") renderForm();
    updateCfgButtons();
    validateCfg();
    toast("Saved, backup kept");
  } catch (e) {
    cfgStatus("bad", String(e));
    toast("Not saved", true);
  }
}
$("cfgSave").onclick = saveConfig;
