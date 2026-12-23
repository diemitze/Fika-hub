import { $, MAPS, invoke } from "./core.js";

// ============================ helpers ============================

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const mapName = (id) => MAPS[(id || "").toLowerCase()] || id || "Unknown";

// plain placeholder avatar: light head and shoulders on a grey disc
export function avatarHtml() {
  return `<svg class="av-sil" viewBox="0 0 64 64"><rect width="64" height="64" fill="#b9bcc2"/><circle cx="32" cy="25" r="11" fill="#eceef1"/><path d="M10 64c1.5-13 10-20 22-20s20.5 7 22 20z" fill="#eceef1"/></svg>`;
}
export function paintAvatar(el, n) {
  el.innerHTML = n ? avatarHtml() : "?";
  el.classList.toggle("av", !!n);
}

export function human(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
  return String(n);
}
export function bytes(b) {
  if (!b) return "-";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) {
    b /= 1024;
    i++;
  }
  return (b >= 100 || i === 0 ? b.toFixed(0) : b.toFixed(1)) + " " + u[i];
}
export function dur(s) {
  if (!s && s !== 0) return "-";
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  if (h >= 24) return Math.floor(h / 24) + "d " + (h % 24) + "h";
  if (h) return h + "h " + m + "m";
  if (m) return m + "m " + (s % 60) + "s";
  return s + "s";
}
export function ago(unix) {
  if (!unix) return "never";
  const s = Math.max(0, Date.now() / 1000 - unix);
  if (s < 90) return "just now";
  return dur(Math.floor(s)).split(" ")[0] + " ago";
}

export function toast(msg, bad) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.toggle("bad", !!bad);
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 2400);
}

let confirmDone = null;
export function confirmBox(title, body, yes = "OK", no = "Cancel") {
  // a newer question replaces the open one, which counts as declined
  confirmDone?.(false);
  return new Promise((resolve) => {
    $("modalTitle").textContent = title;
    $("modalBody").textContent = body;
    $("modalYes").textContent = yes;
    $("modalNo").textContent = no;
    $("modal").hidden = false;
    const done = (v) => {
      confirmDone = null;
      $("modal").hidden = true;
      $("modalYes").onclick = $("modalNo").onclick = null;
      resolve(v);
    };
    confirmDone = done;
    $("modalYes").onclick = () => done(true);
    $("modalNo").onclick = () => done(false);
  });
}

// rewriting only on change keeps focus and hover where they are
export function setHtml(el, html) {
  if (el._html === html) return;
  const rows = () => [...el.querySelectorAll("[tabindex]")];
  const held = rows().includes(document.activeElement) ? JSON.stringify(document.activeElement.dataset) : null;
  el.innerHTML = el._html = html;
  if (held)
    rows()
      .findLast((r) => JSON.stringify(r.dataset) === held)
      ?.focus();
}

export async function call(cmd, args) {
  try {
    return await invoke(cmd, args);
  } catch (e) {
    toast(String(e), true);
    throw e;
  }
}

const RANKS = ["Rookie", "Survivor", "Hardened", "Relentless", "Reborn", "Initiate", "Conductor"];
// empty while unranked
export const rankName = (n) => RANKS[n - 1] || "";
