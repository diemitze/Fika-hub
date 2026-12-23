import { $, $$, state } from "./core.js";
import { esc, setHtml, toast } from "./helpers.js";
import { goto } from "./nav.js";
import { plural } from "./launch.js";
import { SERIOUS_RE, curRun, inRun, renderLog, setStream } from "./console.js";

// ============================ issues ============================

const base = (p) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop();

// SPT's modloader-* locale strings and BepInEx's chainloader messages, turned into plain advice
const MOD_RULES = [
  [
    /Mod: (.+?) requires: (.+?) version: (.+?)\. Current installed version is: (.+)/,
    (m) => `${m[1]} needs ${m[2]} ${m[3]}, but ${m[4]} is installed.`,
  ],
  [
    /Mod: (.+?) requires: (.+?) to be installed/,
    (m) => `${m[1]} needs ${m[2]}, which isn't installed. This can stop every server mod from loading.`,
  ],
  [/NO MODS WILL BE LOADED/, () => "No server mods were loaded because of the problems above."],
  [/Exception occured while loading a mod at path: (.+)/, (m) => `The mod in ${base(m[1])} threw an error while loading.`],
  [/Mod: (.+?) is not compatible with the current version of SPT\. It was made for SPT: (\S+)/, (m) => `${m[1]} was made for SPT ${m[2]}.`],
  [/requires a minimum SPT version of `(.+?)`/, (m) => `A mod needs at least SPT ${m[1]}.`],
  [/Mod: (.+?) is incompatible with: (.+)/, (m) => `${m[1]} conflicts with ${m[2]}.`],
  [/Mod \((.+?)\) is a client mod/, (m) => `${m[1]} is a client mod sitting in the server mods folder.`],
  [/Mod \((.+?)\) is a pre-4\.0\.0 server mod/, (m) => `${m[1]} is an old pre-4.0 server mod.`],
  [/more than one version of: (.+?) mod/, (m) => `${m[1]} is installed twice, so neither copy loads.`],
  [/Failed to load mod metadata for: (.+)/, (m) => `${base(m[1])} has no readable mod metadata.`],
  [/Duplicate mod metadata found for mod at path: (.+)/, (m) => `${base(m[1])} has its metadata twice.`],
  [/A folder called: \((.+?)\) exists in your mods folder/, (m) => `${m[1]} was unpacked into the mods folder the wrong way.`],
  [/Cyclic dependency detected/, () => "Two or more mods depend on each other in a loop. The server won't start."],
  [/Could not load \[(.+?)\] because it has missing dependencies: (.+)/, (m) => `${m[1]} needs ${m[2]}.`],
  [/Could not load \[(.+?)\] because it is incompatible with: (.+)/, (m) => `${m[1]} conflicts with ${m[2]}.`],
  [/Skipping \[(.+?)\] because it has a dependency that was not loaded/, (m) => `${m[1]} was skipped because something it needs failed.`],
  [/Error loading \[(.+?)\]/, (m) => `${m[1]} failed to load.`],
];
const SPT_LINE = /^\[[^\]]*\]\[(\w+)\]\[([^\]]+)\]\s*(.*)$/;
const BEP_LINE = /^\[(\w+)\s*:\s*([^\]]+?)\s*\]\s*(.*)$/;
const BAD_LEVEL = /^(error|fatal|critical)$/i;

function issueOf(l) {
  const t = l.text;
  if (t.startsWith("[Fika Hub]")) return SERIOUS_RE.test(t) ? { kind: "crash", src: "Fika Hub", msg: t.slice(11), key: t } : null;
  let lvl = "",
    src = "",
    msg = t;
  const m = SPT_LINE.exec(t) || BEP_LINE.exec(t);
  if (m) {
    [, lvl, src, msg] = m;
    src = src.split(".").pop();
  }
  for (const [re, hint] of MOD_RULES) {
    const r = re.exec(msg);
    if (r) return { kind: "mod", src, msg, hint: hint(r), key: "mod|" + msg };
  }
  const bad = m ? BAD_LEVEL.test(lvl) : l.lvl === "error";
  if (!bad) return null;
  // ids, item names, paths and numbers vary between repeats of the same problem
  const norm = msg.replace(/\S*[_\d/\\]\S*/g, "*");
  return { kind: /fatal|critical/i.test(lvl) ? "fatal" : "error", src, msg, key: src + "|" + norm };
}

// grouped per run as lines arrive, so trimming the buffer doesn't lose early load errors
export function addIssue(stream, l) {
  const iss = issueOf(l);
  if (!iss) return;
  let found = state.issues[stream].get(l.run);
  if (!found) state.issues[stream].set(l.run, (found = new Map()));
  const g = found.get(iss.key);
  if (g) {
    g.n++;
    if (g.vars.size < 50) g.vars.add(iss.msg);
  } else if (found.size < 1000 || iss.kind === "mod") found.set(iss.key, { ...iss, n: 1, vars: new Set([iss.msg]) });
}

function issuesIn(stream, runFilter) {
  const groups = new Map();
  for (const [run, found] of state.issues[stream]) {
    if (!runFilter({ run })) continue;
    for (const [key, g] of found) {
      const sum = groups.get(key);
      if (!sum) groups.set(key, { ...g, vars: new Set(g.vars) });
      else {
        sum.n += g.n;
        for (const v of g.vars) if (sum.vars.size < 50) sum.vars.add(v);
      }
    }
  }
  const rank = { mod: 0, crash: 1, fatal: 2, error: 3 };
  return [...groups.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || b.n - a.n);
}

const ISSUE_TAG = { mod: ["bad", "Mod load"], crash: ["bad", "Crash"], fatal: ["bad", "Fatal"], error: ["warn", "Error"] };

export function renderIssues() {
  const list = issuesIn(state.stream, inRun);
  const serious = list.some((g) => g.kind !== "error");
  $("issuesCount").textContent = list.length > 99 ? "99+" : list.length;
  $("issuesCount").classList.toggle("bad", serious);
  if ($("issuesPanel").hidden) return;
  const mods = list.filter((g) => g.kind === "mod").length;
  $("issuesSub").textContent = list.length
    ? [mods && plural(mods, "mod problem"), plural(list.length - mods, "other issue")].filter(Boolean).join(" · ")
    : "";
  const rows = list.length
    ? list
        .slice(0, 200)
        .map((g, i) => {
          const [cls, label] = ISSUE_TAG[g.kind];
          return `<div class="issue" data-i="${i}" title="Show it in the log" role="button" tabindex="0"><span class="mod-tag ${cls}">${label}</span>
        <div class="issue-msg">${g.src ? `<span class="issue-src">${esc(g.src)}</span>` : ""}${esc(g.msg)}${g.hint ? `<span class="issue-hint">${esc(g.hint)}</span>` : ""}</div>
        <span class="issue-n" title="${g.vars.size > 1 ? "Similar lines with different ids or names" : ""}">${g.n > 1 ? "×" + g.n : ""}${g.vars.size > 1 ? ` · ${g.vars.size >= 50 ? "50+" : g.vars.size} kinds` : ""}</span></div>`;
        })
        .join("")
    : `<div class="empty">Nothing went wrong in this run.</div>`;
  setHtml($("issueList"), rows);
  $$("#issueList .issue").forEach(
    (el) =>
      (el.onclick = () => {
        const g = list[+el.dataset.i];
        // a digit-free chunk of the message, so the filter matches every repeat
        $("logSearch").value = (g.msg.split(/\d/).sort((a, b) => b.length - a.length)[0] || g.msg).trim().slice(0, 60);
        renderLog(true);
      }),
  );
  state.issueList = list;
}

export function toggleIssues(open = $("issuesPanel").hidden) {
  $("issuesPanel").hidden = !open;
  $("issuesBtn").classList.toggle("on", open);
  renderIssues();
}
$("issuesBtn").onclick = () => toggleIssues();
$("issuesClose").onclick = () => toggleIssues(false);
$("issuesCopy").onclick = async () => {
  const t = (state.issueList || [])
    .map(
      (g) => `[${ISSUE_TAG[g.kind][1]}] ${g.src ? g.src + ": " : ""}${g.msg}${g.n > 1 ? ` (x${g.n})` : ""}${g.hint ? "\n  " + g.hint : ""}`,
    )
    .join("\n");
  if (!t) return toast("Nothing to copy");
  try {
    await navigator.clipboard.writeText(t);
    toast("Copied the issues");
  } catch {
    toast("Clipboard unavailable", true);
  }
};

// the dashboard only shouts about mods that didn't load, not routine errors
function renderModBanner() {
  const counts = [0, 1].map((i) => issuesIn(i, (l) => l.run === curRun(i)).filter((g) => g.kind === "mod"));
  const [srv, hl] = counts;
  const b = $("modFailBanner");
  b.hidden = !srv.length && !hl.length;
  if (b.hidden) return;
  const where = [srv.length && plural(srv.length, "server mod problem"), hl.length && plural(hl.length, "headless plugin problem")].filter(
    Boolean,
  );
  $("modFailText").textContent = `${where.join(" and ")} this run. ${(srv[0] || hl[0]).hint}`;
  b.onclick = () => {
    setStream(srv.length ? 0 : 1);
    goto("console");
    toggleIssues(true);
  };
}

let issuesT = 0;
export function refreshIssuesSoon() {
  if (Date.now() - issuesT < 1500) return;
  issuesT = Date.now();
  renderModBanner();
  if (state.page === "console") renderIssues();
}
