import { $, $$, MODE_TEXT, invoke, noGame, state } from "./core.js";
import { ago, avatarHtml, dur, esc, human, paintAvatar, toast, rankName } from "./helpers.js";
import { saveSettings } from "./settings.js";
import { refreshHealth } from "./install.js";
import { paintXp } from "./stats.js";

// ============================ mode + profile ============================

export function renderMode() {
  $$("#modeSeg button").forEach((b) => b.classList.toggle("on", b.dataset.mode === state.mode));
  $("goSub").textContent = MODE_TEXT[state.mode];
  document.querySelector(".cmd-who").style.opacity = noGame(state.mode) ? ".45" : "";
}
$$("#modeSeg button").forEach(
  (b) =>
    (b.onclick = () => {
      if (state.status?.active) return toast("Stop first to change mode");
      state.mode = b.dataset.mode;
      state.settings.launchMode = state.mode;
      saveSettings();
      renderMode();
      refreshHealth();
    }),
);

export async function refreshProfiles() {
  state.profiles = await invoke("list_profiles");
  const players = state.profiles.filter((p) => !p.headless);
  if (!players.find((p) => p.id === state.profileId)) state.profileId = players[0]?.id || null;
  renderWho();
  renderOperator();
}

function renderWho() {
  const p = state.profiles.find((x) => x.id === state.profileId);
  paintAvatar($("whoAvatar"), p ? p.nickname : null);
  $("whoName").textContent = p ? p.nickname : "No profile";
  $("whoSub").textContent = p ? `Lv ${p.level} ${p.side || ""} · ${p.username}` : "Create one in the SPT launcher";
  const players = state.profiles.filter((x) => !x.headless);
  $("whoMenu").innerHTML = players.length
    ? players
        .map(
          (x) => `<div class="who-item ${x.id === state.profileId ? "sel" : ""}" data-id="${esc(x.id)}" role="button" tabindex="0">
        <div class="who-avatar av">${avatarHtml()}</div>
        <div><b>${esc(x.nickname)}</b><small>Lv ${x.level} · ${esc(x.username)}${x.valid ? "" : " · incomplete"}</small></div></div>`,
        )
        .join("")
    : `<div class="who-empty">No player profiles on the host yet.</div>`;
  $$(".who-item").forEach(
    (el) =>
      (el.onclick = () => {
        state.profileId = el.dataset.id;
        state.settings.lastProfile = state.profileId;
        saveSettings();
        closeWhoMenu();
        renderWho();
        renderOperator();
        refreshHealth();
      }),
  );
}
export function closeWhoMenu() {
  const menu = $("whoMenu");
  if (menu.hidden) return;
  if (menu.contains(document.activeElement)) $("whoBtn").focus();
  menu.hidden = true;
}
$("whoBtn").onclick = (e) => {
  e.stopPropagation();
  if ($("whoBtn").classList.contains("locked")) return;
  $("whoMenu").hidden = !$("whoMenu").hidden;
  // detail 0 means it came from the keyboard
  if (!$("whoMenu").hidden && !e.detail) $("whoMenu").querySelector(".who-item.sel, .who-item")?.focus();
};
document.addEventListener("click", (e) => {
  if (!e.target.closest(".cmd-who")) closeWhoMenu();
});
document.querySelector(".cmd-who").addEventListener("focusout", (e) => {
  if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) $("whoMenu").hidden = true;
});

// hidden on installs older than 5.0, which have neither
function paintRank(p) {
  $("opRankRow").hidden = !!p && p.tarCoins == null;
  const rank = p?.leagueRank || 0;
  $("opRankRow").classList.toggle("ranked", !!rankName(rank));
  $("opRankEmblem").textContent = rankName(rank) ? rank : "-";
  $("opRank").textContent = rankName(rank) || "Unranked";
  const points = p?.leagueNext ? `${p.leaguePoints} of ${p.leagueNext} points` : p?.leaguePoints ? `${p.leaguePoints} points` : "";
  $("opRankPoints").textContent = "League rank" + (points && ` · ${points}`);
  $("opPips").innerHTML = Array.from({ length: 7 }, (_, i) => `<i class="${i < rank ? "on" : ""}"></i>`).join("");
  $("opCoins").textContent = (p?.tarCoins || 0).toLocaleString();
}

function renderOperator() {
  const p = state.profiles.find((x) => x.id === state.profileId);
  paintRank(p);
  if (!p) {
    $("opName").textContent = "No profile";
    $("opSub").textContent = "Nothing to show yet";
    return;
  }
  const sr = p.raids ? Math.round((p.survived / p.raids) * 100) : null;
  const kd = p.deaths ? (p.kills / p.deaths).toFixed(2) : p.kills ? String(p.kills) : "-";
  $("opLevel").textContent = p.level;
  paintXp($("opXp"), $("opXpText"), p);
  $("opName").textContent = p.nickname;
  $("opSub").textContent = `${p.edition || "Unknown edition"}${p.prestige ? " · Prestige " + p.prestige : ""}`;
  $("opSide").textContent = (p.side || "-").toUpperCase();
  $("opSide").className = "side-tag " + (p.side || "").toLowerCase();
  $("opSr").textContent = sr === null ? "-" : sr + "%";
  $("opRaids").textContent = `${p.survived} of ${p.raids} raids`;
  $("opLast").textContent = "Last raid " + ago(p.lastSession);
  $("opKd").textContent = kd;
  $("opKills").textContent = `${human(p.kills)} kills, ${human(p.deaths)} deaths`;
  $("opPmc").textContent = human(p.pmcKills);
  $("opBoss").textContent = human(p.bossKills);
  $("opHs").textContent = human(p.headshots) + (p.kills ? ` · ${Math.round((p.headshots / p.kills) * 100)}%` : "");
  $("opStreak").textContent = p.longestStreak + (p.winStreak ? ` (now ${p.winStreak})` : "");
  $("opRub").textContent = "₽ " + human(p.roubles);
  $("opTime").textContent = p.lifetimeSecs ? dur(p.lifetimeSecs).split(" ").slice(0, 2).join(" ") : "-";
  $("opSaved").textContent = "saved " + dur(p.savedAgo).split(" ")[0] + " ago";
  $("opInvalid").hidden = p.valid;
}
