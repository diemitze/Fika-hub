import { $, $$, invoke, noGame, state } from "./core.js";
import { esc } from "./helpers.js";
import { goto } from "./nav.js";
import { plural } from "./launch.js";
import { refreshHealth } from "./install.js";

// ============================ setup check ============================

let checkResolve = null;

async function runChecks(forLaunch) {
  $("checks").hidden = false;
  $("checksTitle").textContent = "Checking setup…";
  $("checkList").innerHTML = `<div class="empty">Looking at installs, ports and profiles…</div>`;
  $("checksLaunch").hidden = true;
  const profile = noGame(state.mode) ? null : state.profileId;
  let list = [];
  try {
    list = await invoke("health_check", { mode: state.mode, profile });
  } catch (e) {
    list = [{ level: "bad", title: String(e) }];
  }
  const bad = list.filter((c) => c.level === "bad").length;
  const warn = list.filter((c) => c.level === "warn").length;
  $("checksTitle").textContent = bad ? `${plural(bad, "problem")} found` : warn ? `Ready, ${plural(warn, "warning")}` : "All good";
  // problems first, the passing checks are just reassurance
  const order = { bad: 0, warn: 1, ok: 2 };
  list.sort((a, b) => order[a.level] - order[b.level]);
  $("checkList").innerHTML = list
    .map(
      (c, i) => `<div class="check-row ${c.level}"><span class="dot"></span>
      <div><b>${esc(c.title)}</b>${c.fix ? `<small>${esc(c.fix)}</small>` : ""}</div>
      ${c.go ? `<button class="ghost sm" data-check-go="${c.go}">Open</button>` : "<span></span>"}</div>`,
    )
    .join("");
  $$("[data-check-go]").forEach(
    (b) =>
      (b.onclick = () => {
        closeChecks(false);
        goto(b.dataset.checkGo);
      }),
  );
  $("checksLaunch").hidden = !forLaunch;
  return { bad, warn };
}

function closeChecks(launch) {
  $("checks").hidden = true;
  refreshHealth();
  if (checkResolve) {
    checkResolve(launch);
    checkResolve = null;
  }
}
$("btnCheck").onclick = () => runChecks(false);
$("checksClose").onclick = () => closeChecks(false);
$("checksLaunch").onclick = () => closeChecks(true);
$("checksRerun").onclick = () => runChecks(!$("checksLaunch").hidden);

/// Resolves true when launch should go ahead. Only stops for real problems.
export async function preflight() {
  const { bad } = await runChecks(true);
  if (!bad) {
    $("checks").hidden = true;
    return true;
  }
  return new Promise((r) => (checkResolve = r));
}
