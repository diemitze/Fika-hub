import { $, MODE_TEXT, invoke, state } from "./core.js";
import { dur, esc, human, mapName, setHtml } from "./helpers.js";
import { setStream } from "./console.js";
import { goto } from "./nav.js";
import { plural } from "./launch.js";

// ============================ session feed + recent form ============================

const SHOWN = 40;
const FORM = 12;

const names = (list) => esc((list || []).join(", "));
const EVENTS = {
  launch: (e) => ["faint", "<b>Launched</b>", esc([MODE_TEXT[e.mode], e.profile].filter(Boolean).join(" · "))],
  player_join: (e) => ["accent", `<b>${names(e.names)}</b> connected`, ""],
  player_leave: (e) => ["faint", `<b>${names(e.names)}</b> left`, ""],
  headless_crash: () => ["err", "<b>Headless crashed</b>", "Open the log", 1],
  headless_restart: (e) => ["warn", "<b>Headless restarted</b>", e.by === "raid_limit" ? "raid limit reached" : ""],
  headless_stop: () => ["faint", "<b>Headless stopped</b>", ""],
  server_crash: () => ["err", "<b>Server crashed</b>", "Open the log", 0],
  server_hang: () => ["warn", "<b>Server stopped answering</b>", "Open the log", 0],
  server_restart: () => ["warn", "<b>Server restarted</b>", ""],
  game_crash: () => ["err", "<b>Your game crashed</b>", "Open the log", 2],
  game_exit: (e) => (e.code === 0 ? ["faint", "<b>Your game closed</b>", ""] : null),
  escape: (e) => ["gold", `<b>${esc(e.nickname)}</b> escaped Tarkov`, ""],
};

const me = () => state.profiles.find((p) => p.id === state.profileId)?.nickname;
// old records hold bare names, which must not match a missing profile
const mine = (r) => r.players.find((p) => p.name && p.name === me());

function raidEnd(r) {
  const cut = r.why !== "finished";
  const outcome = mine(r)?.outcome;
  const color = cut ? "warn" : outcome === "survived" ? "ok" : outcome === "died" ? "err" : "info";
  const who = r.players
    .filter((p) => p.name)
    .map((p) => [p.name, p.outcome, p.kills && plural(p.kills, "kill"), p.xp && human(p.xp) + " XP"].filter(Boolean).join(" "))
    .join(", ");
  const title = `<b>${esc(mapName(r.map))}</b> ${cut ? "cut short, " + esc(r.why) : "finished"}`;
  return [color, title, esc([dur(Math.max(0, r.end - r.start)), who].filter(Boolean).join(" · "))];
}

function renderFeed(events, raids) {
  const from = events.findLastIndex((e) => e.kind === "launch");
  const start = events[from]?.t;
  if (start == null) return setHtml($("feedList"), `<div class="empty">Nothing yet.</div>`);
  const rows = events
    .slice(from)
    .map((e) => ({ t: e.t, row: EVENTS[e.kind]?.(e) }))
    .concat(
      raids.done.filter((r) => r.end >= start).map((r) => ({ t: r.end, row: raidEnd(r) })),
      raids.live
        .filter((r) => r.start)
        .map((r) => ({ t: r.start, row: ["info", `<b>${esc(mapName(r.map))}</b> started`, names(r.players)] })),
    )
    .filter((x) => x.row)
    .sort((a, b) => b.t - a.t)
    .slice(0, SHOWN);
  const time = (t) => new Date(t * 1000).toTimeString().slice(0, 5);
  $("feedSince").textContent = "since " + time(start);
  setHtml(
    $("feedList"),
    rows
      .map(({ t, row: [color, title, sub, log] }) => {
        const link = log == null ? "" : ` data-log="${log}" role="button" tabindex="0"`;
        return `<div class="ev"${link}><time>${time(t)}</time><i style="background:var(--${color})"></i><div>${title}${sub ? ` <small>${sub}</small>` : ""}</div></div>`;
      })
      .join(""),
  );
}

$("feedList").addEventListener("click", (e) => {
  const row = e.target.closest("[data-log]");
  if (!row) return;
  setStream(+row.dataset.log);
  goto("console");
});

function renderForm(done) {
  const last = done.filter(mine).slice(-FORM);
  $("opForm").hidden = !last.length;
  $("opFormText").textContent = last.length === 1 ? "Last raid" : `Last ${last.length} raids, newest on the right`;
  setHtml(
    $("opFormBar"),
    last
      .map((r) => {
        const p = mine(r);
        const tip = [mapName(r.map), p.outcome || "no result", p.kills != null && plural(p.kills, "kill")].filter(Boolean).join(", ");
        return `<i class="${esc(p.outcome || "")}" title="${esc(tip)}"></i>`;
      })
      .join(""),
  );
}

let busy = false;
export async function pollFeed() {
  if (busy || state.minimized || state.page !== "dashboard") return;
  busy = true;
  try {
    const [events, raids] = await Promise.all([invoke("history", { limit: 1500 }), invoke("raids_list", { limit: 200 })]);
    renderForm(raids.done);
    renderFeed(events, raids);
  } catch {
    // the next poll tries again
  } finally {
    busy = false;
  }
}
setInterval(pollFeed, 5000);
