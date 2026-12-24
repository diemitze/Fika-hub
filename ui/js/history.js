import { $, $$, MODE_TEXT, invoke, state } from "./core.js";
import { ago, bytes, call, confirmBox, dur, esc, setHtml, toast } from "./helpers.js";
import { saveUi } from "./boot.js";
import { refreshProfiles } from "./profile.js";
import { plural } from "./launch.js";

// ============================ history ============================

const EVENT_TEXT = {
  headless_crash: "headless crash",
  headless_restart: "headless restart",
  headless_stop: "headless stopped",
  server_crash: "server crash",
  server_restart: "server restart",
  server_hang: "server stuck",
  game_exit: "game closed",
  game_crash: "game crash",
};

export function when(t) {
  const d = new Date(t * 1000);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " " + d.toTimeString().slice(0, 5);
}

function sessionsFrom(events) {
  const out = [];
  let cur = null;
  for (const e of events) {
    if (e.kind === "launch") {
      if (cur && !cur.end) ((cur.end = e.t), (cur.why = "no clean stop recorded"));
      cur = { start: e.t, launch: e, counts: {}, end: null, why: null };
      out.push(cur);
    } else if (e.kind === "stop") {
      if (cur && !cur.end) {
        cur.end = e.t;
        cur.why = e.why;
      }
    } else if (cur && !cur.end && EVENT_TEXT[e.kind]) {
      cur.counts[e.kind] = (cur.counts[e.kind] || 0) + 1;
    }
  }
  return out.reverse();
}

export async function loadHistory() {
  const events = await invoke("history", { limit: 3000 }).catch(() => []);
  const all = sessionsFrom(events);
  const sessions = all.slice(0, state.histAll ? 60 : HIST_SHOWN);
  const live = state.status?.active;
  state.histLive = live && all[0] && !all[0].end ? all[0].start : null;
  const older = Math.min(all.length, 60) - HIST_SHOWN;
  const toggle =
    older <= 0 ? "" : `<button class="ghost sm hist-more" id="histMore">${state.histAll ? "Show fewer" : `Show ${older} older`}</button>`;
  $("sessionList").innerHTML = sessions.length
    ? sessions
        .map((s, i) => {
          const l = s.launch;
          const open = !s.end && i === 0 && live;
          const len = (s.end || (open ? Date.now() / 1000 : s.start)) - s.start;
          const vers = [l.spt && "SPT " + l.spt, l.fika && "Fika " + l.fika].filter(Boolean).join(" · ");
          const tags = Object.entries(s.counts).map(([k, n]) => {
            const cls = k.endsWith("crash") ? "bad" : "warn";
            return `<span class="mod-tag ${cls}">${EVENT_TEXT[k]}${n > 1 ? " ×" + n : ""}</span>`;
          });
          if (open) tags.unshift(`<span class="mod-tag ok">Running</span>`);
          return `<div class="session"><div class="session-top"><b>${when(s.start)}</b><span class="muted">${MODE_TEXT[l.mode] || l.mode || ""}</span>
        <div class="spacer"></div><span class="muted small">${dur(Math.round(len))}</span></div>
      <div class="session-meta">${esc([l.profile, vers].filter(Boolean).join(" · "))}${s.why ? " · ended: " + esc(s.why) : ""}</div>
      ${tags.length ? `<div class="session-tags">${tags.join("")}</div>` : ""}</div>`;
        })
        .join("") + toggle
    : `<div class="empty">No sessions yet. They're recorded from the next launch on.</div>`;
  if ($("histMore"))
    $("histMore").onclick = () => {
      state.histAll = !state.histAll;
      loadHistory();
    };
  loadBackups();
}

const HIST_SHOWN = 10;

$("histClear").onclick = async () => {
  const ok = await confirmBox(
    "Clear session history?",
    "Past sessions and their crash/restart tags are removed. A running session is kept.",
    "Clear",
  );
  if (!ok) return;
  await call("history_clear", { keepFrom: state.histLive ?? null });
  state.histAll = false;
  loadHistory();
};

const BK_REASON = { launch: "Before launch", manual: "Manual", "before restore": "Before a restore", spt: "SPT" };
state.bk = { list: [], sel: null, picked: new Set(), src: "all", open: new Set() };
const BK_PER_DAY = 2;

async function loadBackups() {
  state.bk.list = await invoke("backup_list").catch(() => []);
  // keep the selection across refreshes if that backup still exists
  if (state.bk.sel && !state.bk.list.some((b) => bkKey(b) === state.bk.sel)) state.bk.sel = null;
  renderBackups();
}
const bkKey = (b) => b.source + ":" + b.id;

function renderBackups() {
  const { list, sel, src } = state.bk;
  const shown = list.filter((b) => src === "all" || b.source === src);
  const size = shown.reduce((n, b) => n + b.profiles.reduce((m, p) => m + p.size, 0), 0);
  $("bkTotal").textContent = shown.length ? `${plural(shown.length, "backup")}, ${bytes(size)}` : "";
  const dayOf = (b) => new Date(b.created * 1000).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  const perDay = new Map();
  for (const b of shown) perDay.set(dayOf(b), (perDay.get(dayOf(b)) || 0) + 1);
  let day = "",
    nth = 0;
  const rows = [];
  for (const b of shown) {
    const d = new Date(b.created * 1000);
    const dayText = dayOf(b);
    const open = state.bk.open.has(dayText);
    if (dayText !== day) {
      day = dayText;
      nth = 0;
      const extra = perDay.get(dayText) - BK_PER_DAY;
      const more =
        extra > 0
          ? `<button class="textbtn small" data-bk-day="${esc(dayText)}">${open ? "Show fewer" : `Show ${extra} more`}</button>`
          : "";
      rows.push(`<div class="bk-day">${esc(dayText)}${more}</div>`);
    }
    const on = bkKey(b) === sel;
    if (nth++ >= BK_PER_DAY && !open && !on) continue;
    const players = b.profiles.filter((p) => !p.headless);
    const who = players.map((p) => `${esc(p.nickname)} <span>Lv ${p.level}</span>`).join(", ") || "Headless only";
    rows.push(`<div class="bk-row ${on ? "sel" : ""}" data-bk="${esc(bkKey(b))}" role="button" tabindex="0">
      <span class="bk-radio"></span>
      <div class="bk-time"><b>${d.toTimeString().slice(0, 5)}</b><small>${ago(b.created)}</small></div>
      <div class="bk-who">${who}</div>
      <span class="bk-src ${b.source}">${esc(BK_REASON[b.reason] || b.reason)}</span>
      ${b.source === "app" ? `<button class="textbtn small" data-bk-del="${esc(b.id)}" title="Delete this backup">Delete</button>` : `<span class="bk-gap"></span>`}
    </div>`);
    if (on) {
      rows.push(
        `<div class="bk-detail">${b.profiles
          .map(
            (p) => `<label class="bk-prof">
          <input type="checkbox" data-prof="${esc(p.id)}" ${state.bk.picked.has(p.id) ? "checked" : ""}>
          <span class="bk-check"></span><b>${esc(p.nickname || p.id)}</b>
          <small>Lv ${p.level} · ${bytes(p.size)}${p.headless ? " · headless" : ""}</small></label>`,
          )
          .join("")}</div>`,
      );
    }
  }
  setHtml(
    $("backupList"),
    rows.length
      ? rows.join("")
      : `<div class="empty">${list.length ? "None from that source." : "No backups yet. SPT makes its own as you play, and Fika Hub makes one at each launch."}</div>`,
  );

  $$(".bk-row").forEach(
    (el) =>
      (el.onclick = (e) => {
        if (e.target.closest("[data-bk-del]")) return;
        const key = el.dataset.bk;
        if (state.bk.sel === key) return;
        state.bk.sel = key;
        const b = list.find((x) => bkKey(x) === key);
        state.bk.picked = new Set(b.profiles.map((p) => p.id));
        renderBackups();
      }),
  );
  $$("[data-bk-day]").forEach(
    (btn) =>
      (btn.onclick = () => {
        const d = btn.dataset.bkDay;
        state.bk.open.has(d) ? state.bk.open.delete(d) : state.bk.open.add(d);
        renderBackups();
      }),
  );
  $$("[data-prof]").forEach(
    (c) =>
      (c.onchange = () => {
        c.checked ? state.bk.picked.add(c.dataset.prof) : state.bk.picked.delete(c.dataset.prof);
        paintBkBar();
      }),
  );
  $$("[data-bk-del]").forEach(
    (btn) =>
      (btn.onclick = async () => {
        if (!(await confirmBox("Delete this backup?", "Its copied profiles are removed from disk for good.", "Delete"))) return;
        await call("backup_delete", { id: btn.dataset.bkDel }).catch(() => {});
        loadBackups();
      }),
  );
  paintBkBar();
}

export function paintBkBar() {
  const b = state.bk.list.find((x) => bkKey(x) === state.bk.sel);
  const n = b ? b.profiles.filter((p) => state.bk.picked.has(p.id)).length : 0;
  const serverUp = !!state.status?.portOpen;
  $("bkBar").classList.toggle("ready", !!b);
  $("bkSel").innerHTML = !b
    ? "Pick a backup to load"
    : serverUp
      ? `<b>${when(b.created)}</b> · stop the server before loading`
      : `<b>${when(b.created)}</b> · ${plural(n, "profile")} selected`;
  $("bkLoad").disabled = !b || !n || serverUp;
}

$$("#bkFilter button").forEach(
  (btn) =>
    (btn.onclick = () => {
      state.bk.src = btn.dataset.src;
      saveUi();
      $$("#bkFilter button").forEach((x) => x.classList.toggle("on", x === btn));
      renderBackups();
    }),
);

$("bkLoad").onclick = async () => {
  const b = state.bk.list.find((x) => bkKey(x) === state.bk.sel);
  if (!b) return;
  const picked = b.profiles.filter((p) => state.bk.picked.has(p.id));
  const names = picked.map((p) => p.nickname || p.id).join(", ");
  const from = `${when(b.created)} (${b.source === "spt" ? "SPT backup" : "Fika Hub backup"})`;
  const body = `This copies ${names} from ${from} into user\\profiles and overwrites the current ${picked.length === 1 ? "file" : "files"}.\n\nAnything played since then is lost. A copy of the current profiles is saved first, so you can load that back if this was a mistake.`;
  if (!(await confirmBox("Load this backup?", body, "Overwrite profiles"))) return;
  try {
    const n = await invoke("backup_restore", { source: b.source, id: b.id, profiles: picked.map((p) => p.id) });
    toast(`Loaded ${plural(n, "profile")} from ${when(b.created)}`);
  } catch (e) {
    toast(String(e), true);
  }
  state.bk.sel = null;
  loadBackups();
  refreshProfiles();
};

$("histRefresh").onclick = loadHistory;
$("bkNow").onclick = async () => {
  try {
    const b = await invoke("backup_create");
    toast(b ? "Profiles backed up" : "Nothing changed since the last backup");
  } catch (e) {
    toast(String(e), true);
  }
  loadBackups();
};
$("bkOpen").onclick = () => call("backup_open").catch(() => {});
$("diagExport").onclick = async () => {
  $("diagExport").disabled = true;
  try {
    if (await invoke("export_diagnostics")) toast("Diagnostics saved");
  } catch (e) {
    toast(String(e), true);
  }
  $("diagExport").disabled = false;
};
