import { $, invoke, state } from "./core.js";
import { dur, esc, human, mapName } from "./helpers.js";
import { playerStatus } from "./lobby.js";
import { when } from "./history.js";

// ============================ player stats ============================

function xpInfo(p) {
  const span = p.xpNext - p.xpStart;
  if (span <= 0) return { pct: 0, html: "" };
  const done = Math.min(span, Math.max(0, p.experience - p.xpStart));
  const pct = (done / span) * 100;
  return {
    pct,
    html: `<span><b>${human(done)}</b> / ${human(span)} XP</span><span class="xp-next">${pct.toFixed(pct < 10 ? 1 : 0)}% to <b>Lv ${p.level + 1}</b></span>`,
  };
}
export function paintXp(bar, meta, p) {
  const x = xpInfo(p);
  bar.style.width = x.pct + "%";
  meta.innerHTML = x.html;
}

$("opMore").onclick = () => state.profileId && openStats(state.profileId);
$("playerList").onclick = $("liveSquad").onclick = (e) => {
  const row = e.target.closest("[data-nick]");
  if (!row) return;
  const nick = row.dataset.nick.toLowerCase();
  const live = (state.lobby?.players || []).find((x) => x.nickname.toLowerCase() === nick);
  const p = state.profiles.find((x) => x.nickname.toLowerCase() === nick);
  openStats(p?.id, live, row.dataset.nick);
};
$("statsClose").onclick = () => ($("statsOv").hidden = true);
$("statsOv").onclick = (e) => e.target === $("statsOv") && ($("statsOv").hidden = true);

let statsSeq = 0;
async function openStats(id, live, nick) {
  const seq = ++statsSeq;
  $("statsOv").hidden = false;
  $("statsBody").innerHTML = `<div class="empty">Loading</div>`;
  let d = null;
  if (id) d = await invoke("profile_stats", { id }).catch(() => null);
  if (seq !== statsSeq) return;
  if (!d) {
    // not on this host (or unreadable): all Fika told us is the presence line
    $("statsBody").innerHTML = `<div class="st-head"><div class="op-badge">${live ? live.level : "?"}</div>
      <div class="op-name"><b>${esc(nick || "Unknown")}</b><small>No profile file on this host, so only live info is available.</small></div></div>
      ${live ? `<div class="st-live">${esc(liveText(live))}</div>` : ""}`;
    return;
  }
  $("statsBody").innerHTML = renderStats(d, live);
  wireCompare(d);
}

function liveText(p) {
  return playerStatus(p, state.lobby?.raids).text;
}

function barList(title, bars, cls) {
  if (!bars.length) return "";
  const max = Math.max(...bars.map((b) => b.value), 1);
  return `<div class="st-card"><h4>${title}</h4>${bars
    .map(
      (b) =>
        `<div class="st-bar ${cls || ""}"><span>${esc(b.label)}</span><div><i style="width:${(b.value / max) * 100}%"></i></div><b>${esc(b.text)}</b></div>`,
    )
    .join("")}</div>`;
}

const SLOT_LABEL = {
  Headwear: "Headwear",
  Earpiece: "Headset",
  FaceCover: "Face cover",
  Eyewear: "Eyewear",
  ArmorVest: "Body armor",
  TacticalVest: "Rig",
  Backpack: "Backpack",
  FirstPrimaryWeapon: "Primary",
  SecondPrimaryWeapon: "Secondary",
  Holster: "Sidearm",
  Scabbard: "Melee",
};
const DOLL_LEFT = ["Headwear", "FaceCover", "Eyewear", "Earpiece"];
const DOLL_RIGHT = ["ArmorVest", "TacticalVest", "Backpack", "Scabbard"];
const DOLL_BOTTOM = ["FirstPrimaryWeapon", "SecondPrimaryWeapon", "Holster"];
const rub = (n) => "₽ " + human(n || 0);

function gearTile(d, slot) {
  const g = d.gear.find((x) => x.slot === slot);
  const label = SLOT_LABEL[slot];
  if (!g) return `<div class="gear empty"><small>${label}</small><span>Empty</span></div>`;
  return `<div class="gear" title="${esc(g.name)}"><div class="gear-t"><small>${label}</small><b>${esc(g.name)}</b>${g.value ? `<em>${rub(g.value)}</em>` : ""}</div></div>`;
}

function renderDoll(d) {
  const col = (slots) => slots.map((s) => gearTile(d, s)).join("");
  return `<div class="doll">
    <div class="doll-col">${col(DOLL_LEFT)}</div>
    <svg class="doll-fig" viewBox="0 0 120 300"><circle cx="60" cy="34" r="19" /><path d="M36 66h48l10 8 6 80-14 4-4-54-4 100 4 90H66l-6-86-6 86H38l4-90-4-100-4 54-14-4 6-80z" /></svg>
    <div class="doll-col">${col(DOLL_RIGHT)}</div>
    <div class="doll-row">${col(DOLL_BOTTOM)}</div>
  </div>`;
}

function block(label, value, sub, cls) {
  return `<div class="st-block"><small>${label}</small><b class="${cls || ""}">${value}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
}

function listCard(title, rows) {
  if (!rows.length) return "";
  return `<div class="st-card"><h4>${title}</h4>${rows.join("")}</div>`;
}

function renderStats(d, live) {
  const p = d.profile;
  const sr = p.raids ? Math.round((p.survived / p.raids) * 100) : null;
  const kd = p.deaths ? (p.kills / p.deaths).toFixed(2) : String(p.kills);
  const xp = xpInfo(p);
  const sub = [p.edition, p.side, d.survivorClass, p.prestige ? "Prestige " + p.prestige : ""].filter(Boolean).join(" · ");
  const longest = (d.groups.find((g) => g.title === "Combat")?.rows.find((r) => r.label === "Longest kill") || {}).value || "-";
  const others = state.profiles.filter((x) => !x.headless && x.id !== p.id);
  const a = d.achievements;
  const q = d.quests;
  const fav = d.favourite;

  const kills = d.lastRaid
    .slice(0, 8)
    .map(
      (k) =>
        `<div class="st-row two"><div><b>${esc(k.name)}</b><small>${k.level ? "Lv " + k.level + " " : ""}${esc(k.side === "Savage" ? "Scav" : k.side)}${k.map ? " · " + esc(mapName(k.map)) : ""}</small></div><div class="r"><b>${Math.round(k.distance)} m</b><small>${esc(k.weapon || "?")} · ${esc(k.bodyPart)}</small></div></div>`,
    );
  const raids = d.raidHistory.map((r) => {
    const cls = r.outcome === "survived" ? "ok" : r.outcome === "died" ? "bad" : "";
    const bits = [r.outcome || "", r.kills ? r.kills + " kills" : "", r.xp ? human(r.xp) + " XP" : ""].filter(Boolean).join(" · ");
    return `<div class="st-row two"><div><b><i class="dot ${cls}"></i>${esc(mapName(r.map))}</b><small>${esc(bits || "no result")}</small></div><div class="r"><small>${r.end ? when(r.end) : ""}</small></div></div>`;
  });
  const wins = a.recent.map(
    (x) =>
      `<div class="st-row two"><div><b>${esc(x.name)}</b><small>${esc(x.rarity)}</small></div><div class="r"><small>${when(x.when)}</small></div></div>`,
  );

  return `
    <div class="st-head">
      <div class="op-badge">${p.level}</div>
      <div class="op-name"><b>${esc(p.nickname)}</b><small>${esc(sub)}</small></div>
      <span class="side-tag ${(p.side || "").toLowerCase()}">${esc((p.side || "-").toUpperCase())}</span>
      <select class="cmp-sel" id="cmpSel"><option value="">Compare with...</option>${others.map((o) => `<option value="${o.id}">${esc(o.nickname)}</option>`).join("")}<option value="*">Everyone</option></select>
    </div>
    <div class="st-xp"><div class="xp-bar"><i style="width:${xp.pct}%"></i></div><div class="xp-meta">${xp.html}</div></div>
    ${live ? `<div class="st-live">${esc(liveText(live))}</div>` : ""}
    <div id="cmpBox"></div>
    <div class="st-hero">
      ${renderDoll(d)}
      <div class="st-stats">
        ${block("Stash value", rub(d.stashValue), `Worn gear ${rub(d.gearValue)}`, "acc")}
        ${block("K/D", kd, `${human(p.kills)} kills, ${human(p.deaths)} deaths`, "acc")}
        ${block("Survival", sr === null ? "-" : sr + "%", `${d.killed} killed, ${d.otherExits} other`, "ok")}
        ${block("Raids", human(p.raids), `${p.survived} survived`)}
        ${block("Quests done", q.done, `${q.active} active · ${q.failed} failed`)}
        ${block("Achievements", `${a.unlocked}<em>/${a.total}</em>`, a.total ? Math.round((a.unlocked / a.total) * 100) + "% unlocked" : "")}
        ${block("Favourite weapon", esc(fav.category || "-"), fav.kills ? `${fav.kills} kills${fav.mastery ? " · mastery " + esc(fav.mastery) : ""}` : "")}
        ${block("Longest kill", esc(longest))}
        ${block("Headshots", human(p.headshots), p.kills ? Math.round((p.headshots * 100) / p.kills) + "% of kills" : "")}
        ${block("Best streak", p.longestStreak, p.winStreak ? `now ${p.winStreak}` : "")}
        ${block("Avg life", d.avgLifeSecs ? dur(d.avgLifeSecs) : "-", "per raid")}
        ${block("In raid", p.lifetimeSecs ? dur(p.lifetimeSecs).split(" ").slice(0, 2).join(" ") : "-", d.registered ? "since " + new Date(d.registered * 1000).toLocaleDateString() : "")}
      </div>
    </div>
    <div class="st-grid">
      ${listCard("Last raid kills", kills)}
      ${listCard("Raid history", raids)}
      ${listCard("Recent achievements", wins)}
      ${barList("Kills by weapon", d.weapons)}
      ${barList("Kills by target", d.targets)}
      ${barList("Damage taken", d.damageTaken, "d")}
      ${barList("Top skills", d.skills)}
      ${d.groups.map((g) => `<div class="st-card"><h4>${esc(g.title)}</h4>${g.rows.map((r) => `<div class="st-row"><span>${esc(r.label)}${r.note ? `<small>${esc(r.note)}</small>` : ""}</span><b>${esc(r.value)}</b></div>`).join("")}</div>`).join("")}
    </div>`;
}

function wireCompare(d) {
  const sel = $("cmpSel");
  if (!sel) return;
  sel.onchange = async () => {
    const box = $("cmpBox");
    if (!sel.value) return (box.innerHTML = "");
    if (sel.value === "*") return (box.innerHTML = leaderboard(d.profile.id));
    box.innerHTML = `<div class="empty">Loading</div>`;
    const want = sel.value;
    const o = await invoke("profile_stats", { id: want }).catch(() => null);
    if (sel.value !== want) return;
    box.innerHTML = o ? compareTable(d, o) : `<div class="empty">Couldn't read that profile.</div>`;
  };
}

function metrics(d) {
  const p = d.profile;
  const combat = (l) => d.groups.find((g) => g.title === "Combat")?.rows.find((r) => r.label === l)?.value || "0";
  const num = (s) => parseFloat(String(s).replace(/[^0-9.]/g, "")) || 0;
  return {
    Level: [p.level, p.level],
    Raids: [p.raids, human(p.raids)],
    "Survival rate": [p.raids ? p.survived / p.raids : 0, p.raids ? Math.round((p.survived / p.raids) * 100) + "%" : "-"],
    "K/D": [p.deaths ? p.kills / p.deaths : p.kills, p.deaths ? (p.kills / p.deaths).toFixed(2) : p.kills],
    Kills: [p.kills, human(p.kills)],
    "PMC kills": [p.pmcKills, human(p.pmcKills)],
    "Boss kills": [p.bossKills, human(p.bossKills)],
    Headshots: [p.headshots, human(p.headshots)],
    "Best streak": [p.longestStreak, p.longestStreak],
    "Longest kill": [num(combat("Longest kill")), combat("Longest kill")],
    "Damage dealt": [num(combat("Damage dealt")), human(num(combat("Damage dealt")))],
    "Quests done": [d.quests.done, d.quests.done],
    Achievements: [d.achievements.unlocked, d.achievements.unlocked],
    "Stash value": [d.stashValue, rub(d.stashValue)],
    "Time in raid": [p.lifetimeSecs, p.lifetimeSecs ? dur(p.lifetimeSecs).split(" ").slice(0, 2).join(" ") : "-"],
  };
}

function compareTable(a, b) {
  const ma = metrics(a);
  const mb = metrics(b);
  const rows = Object.keys(ma)
    .map((k) => {
      const [x, y] = [ma[k][0], mb[k][0]];
      return `<div class="cmp-row"><span>${k}</span><b class="${x > y ? "win" : ""}">${ma[k][1]}</b><b class="${y > x ? "win" : ""}">${mb[k][1]}</b></div>`;
    })
    .join("");
  return `<div class="st-card cmp"><div class="cmp-row cmp-h"><span></span><b>${esc(a.profile.nickname)}</b><b>${esc(b.profile.nickname)}</b></div>${rows}</div>`;
}

function leaderboard(selfId) {
  const rows = state.profiles
    .filter((x) => !x.headless)
    .sort((a, b) => b.kills - a.kills)
    .map((x, i) => {
      const sr = x.raids ? Math.round((x.survived / x.raids) * 100) + "%" : "-";
      const kd = x.deaths ? (x.kills / x.deaths).toFixed(2) : x.kills;
      return `<div class="lb-row ${x.id === selfId ? "me" : ""}"><span>${i + 1}</span><b>${esc(x.nickname)}</b><span>${x.level}</span><span>${human(x.raids)}</span><span>${sr}</span><span>${kd}</span><span>${human(x.kills)}</span><span>${rub(x.roubles)}</span></div>`;
    })
    .join("");
  return `<div class="st-card lb"><div class="lb-row lb-h"><span>#</span><b>Player</b><span>Lvl</span><span>Raids</span><span>Survival</span><span>K/D</span><span>Kills</span><span>Roubles</span></div>${rows}</div>`;
}
