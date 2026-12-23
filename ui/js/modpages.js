import { $, $$, invoke } from "./core.js";
import { esc, toast } from "./helpers.js";

// mod pages: the list the SPT launcher shows under its puzzle-piece button
const mp = { items: [], err: "" };

export async function loadModPages() {
  try {
    mp.items = await invoke("mod_pages");
    mp.err = "";
  } catch (e) {
    mp.items = [];
    mp.err = String(e);
  }
  renderModPages();
}

function renderModPages() {
  const q = $("mpSearch").value.trim().toLowerCase();
  const rows = mp.items.filter((m) => !q || (m.name + " " + m.description).toLowerCase().includes(q));
  $("mpCount").textContent = mp.items.length;
  $("mpList").innerHTML = rows.length
    ? rows
        .map(
          (m, i) => `<button class="mp-item" data-i="${i}">
            <span class="mp-ico" style="background:hsl(${modHue(m.name)} 55% 45%)">${esc(modInitials(m.name))}</span>
            <span class="mp-txt"><b>${esc(m.name)}</b><em>${esc(m.description || m.homePage)}</em></span>
          </button>`
        )
        .join("")
    : `<div class="empty">${esc(mp.err || (mp.items.length ? "No match." : "No mod has registered a page."))}</div>`;
  $$("#mpList .mp-item").forEach((b) => {
    b.onclick = () => invoke("open_mod_page", { path: rows[b.dataset.i].homePage }).catch((e) => toast(String(e), true));
  });
}

function modInitials(n) {
  const w = n.replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] || "?") + (w[1]?.[0] || w[0]?.[1] || "")).toUpperCase();
}
function modHue(n) {
  let h = 0;
  for (const c of n) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
$("mpSearch").oninput = renderModPages;
$("mpRefresh").onclick = loadModPages;
