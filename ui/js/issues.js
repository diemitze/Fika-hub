import { $, $$, state } from "./core.js";
import { esc, setHtml, toast } from "./helpers.js";
import { goto } from "./nav.js";
import { plural } from "./launch.js";
import { curRun, inRun, maskText, revealEntry, setStream } from "./console.js";
import { causeHint, culprit, issueOf, rawText, thrown } from "./logparse.js";

// ============================ issues ============================

// grouped per run as entries come in, so trimming the log doesn't lose early load errors
/** Files an entry under its issue. Returns the kind when it's new and worth counting. */
export function addIssue(stream, e) {
  const iss = issueOf(e);
  if (!iss) return null;
  let found = state.issues[stream].get(e.run);
  if (!found) state.issues[stream].set(e.run, (found = new Map()));
  const g = found.get(iss.key);
  if (g) {
    g.n++;
    if (g.vars.size < 50) g.vars.add(e.msg);
    return null;
  }
  if (found.size >= 1000 && iss.kind !== "mod") return null;
  found.set(iss.key, { ...iss, src: e.src, msg: e.hub ? e.msg.slice(11) : e.msg, first: e, n: 1, vars: new Set([e.msg]) });
  return iss.kind === "noise" ? null : iss.kind;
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
  const rank = { mod: 0, crash: 1, fatal: 2, error: 3, noise: 4 };
  return [...groups.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || b.n - a.n);
}

const ISSUE_TAG = {
  mod: ["bad", "Mod load"],
  crash: ["bad", "Crash"],
  fatal: ["bad", "Fatal"],
  error: ["warn", "Error"],
  noise: ["", "Harmless"],
};

function advice(g) {
  if (g.hint) return g.hint;
  const cause = causeHint(g.first) || thrown(g.first);
  const mod = culprit(g.first);
  return [cause, mod && `The stack trace goes through ${mod}.`].filter(Boolean).join(cause.endsWith(".") ? " " : ". ");
}

async function copyText(t, done) {
  try {
    await navigator.clipboard.writeText(t);
    toast(done);
  } catch {
    toast("Clipboard unavailable", true);
  }
}

let openIssue = null;
export function renderIssues() {
  const all = issuesIn(state.stream, inRun);
  const list = all.filter((g) => g.kind !== "noise");
  const noise = all.length - list.length;
  const serious = list.some((g) => g.kind !== "error");
  $("issuesCount").textContent = list.length > 99 ? "99+" : list.length;
  $("issuesCount").classList.toggle("bad", serious);
  if ($("issuesPanel").hidden) return;
  const mods = list.filter((g) => g.kind === "mod").length;
  $("issuesSub").textContent = list.length
    ? [mods && plural(mods, "mod problem"), list.length > mods && plural(list.length - mods, "other issue")].filter(Boolean).join(" · ")
    : "";
  const row = (g) => {
    const [cls, label] = ISSUE_TAG[g.kind];
    const hint = advice(g);
    const open = openIssue === g.key;
    const more = open
      ? `<div class="issue-more"><pre>${esc(maskText(rawText(g.first)))}</pre>
        <div class="row-btns"><button class="ghost sm" data-act="show">Show in log</button><button class="ghost sm" data-act="copy">Copy</button></div></div>`
      : "";
    return `<div class="issue ${open ? "open" : ""}" data-key="${esc(g.key)}" role="button" tabindex="0"><span class="mod-tag ${cls}">${label}</span>
        <div class="issue-msg">${g.src ? `<span class="issue-src">${esc(g.src)}</span>` : ""}${esc(maskText(g.msg))}${hint ? `<span class="issue-hint">${esc(hint)}</span>` : ""}</div>
        <span class="issue-n">${g.n > 1 ? "×" + g.n : ""}${g.vars.size > 1 ? ` · ${g.vars.size >= 50 ? "50+" : g.vars.size} kinds` : ""}</span>${more}</div>`;
  };
  const rows =
    (list.length ? list.slice(0, 200).map(row).join("") : `<div class="empty">Nothing went wrong in this run.</div>`) +
    (noise ? `<div class="issue-sep">Harmless, not counted</div>${all.slice(list.length).map(row).join("")}` : "");
  setHtml($("issueList"), rows);
  $$("#issueList .issue").forEach(
    (el) =>
      (el.onclick = (e) => {
        const g = all.find((x) => x.key === el.dataset.key);
        const act = e.target.closest("[data-act]")?.dataset.act;
        if (act === "show") return revealEntry(g.first);
        if (act === "copy") return copyText(`${maskText(rawText(g.first))}${advice(g) ? "\n\n" + advice(g) : ""}`, "Copied the error");
        if (e.target.closest(".issue-more")) return;
        openIssue = openIssue === g.key ? null : g.key;
        renderIssues();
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
      (g) =>
        `[${ISSUE_TAG[g.kind][1]}] ${g.src ? g.src + ": " : ""}${maskText(g.msg)}${g.n > 1 ? ` (x${g.n})` : ""}${advice(g) ? "\n  " + advice(g) : ""}`,
    )
    .join("\n");
  if (!t) return toast("Nothing to copy");
  copyText(t, "Copied the issues");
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
