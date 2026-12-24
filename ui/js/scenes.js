import { invoke } from "./core.js";

// ============================ map pictures ============================

// which part of the picture stays in the wide crop
const FOCUS = {
  tarkovstreets: 30,
  sandbox: 35,
  sandbox_high: 35,
  bigmap: 55,
  factory4_day: 55,
  factory4_night: 55,
  woods: 45,
  shoreline: 45,
  lighthouse: 30,
  interchange: 55,
  rezervbase: 60,
  laboratory: 45,
  labyrinth: 55,
};

const cache = new Map();

export async function paintScene(el, location) {
  const map = (location || "").toLowerCase();
  if (!el || el.dataset.map === map) return;
  el.dataset.map = map;
  if (!cache.has(map)) cache.set(map, await invoke("map_art", { map }).catch(() => null));
  if (el.dataset.map !== map) return;
  const src = cache.get(map);
  // a miss isn't kept, the install folders can still change before the next raid
  if (!src) cache.delete(map);
  el.replaceChildren();
  if (!src) return;
  for (const cls of ["sc-glow", "sc-art"]) {
    const img = new Image();
    img.className = cls + (map === "factory4_night" ? " night" : "");
    img.alt = "";
    img.src = src;
    img.style.objectPosition = `50% ${FOCUS[map] ?? 50}%`;
    el.append(img);
  }
}
