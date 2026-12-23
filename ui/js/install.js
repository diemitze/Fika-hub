import { $, invoke, noGame, state } from "./core.js";
import { plural } from "./launch.js";

// ============================ install hue, health glow ============================

// each install gets its own hue, taken from its folder path
export function paintInstall(b) {
  const dir = b.hostDir || b.playerDir || "";
  const name = dir.split(/[\\/]/).filter(Boolean).pop() || "No install";
  let h = 0;
  for (const c of dir.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  document.documentElement.style.setProperty("--inst", `hsl(${h % 360} 85% 62%)`);
  $("chipInst").lastElementChild.textContent = name;
}

let healthBusy = false;
export async function refreshHealth() {
  if (healthBusy) return;
  healthBusy = true;
  try {
    const list = await invoke("health_check", { mode: state.mode, profile: noGame(state.mode) ? null : state.profileId });
    const bad = list.filter((c) => c.level === "bad").length;
    const warn = list.filter((c) => c.level === "warn").length;
    $("goBtn").dataset.health = bad ? "bad" : warn ? "warn" : "ok";
    $("goBtn").title = bad ? `${plural(bad, "problem")} to fix` : warn ? `${plural(warn, "warning")}` : "All checks passed";
  } catch {
    delete $("goBtn").dataset.health;
  }
  healthBusy = false;
}

export function countTo(el, to) {
  const from = parseInt(el.textContent, 10) || 0;
  if (from === to) return (el.textContent = to);
  clearInterval(el._t);
  let n = from;
  el._t = setInterval(() => {
    n += n < to ? 1 : -1;
    el.textContent = n;
    if (n === to) clearInterval(el._t);
  }, 70);
}
