import { $, $$, state } from "./core.js";
import { stepError } from "./console.js";

// ============================ keyboard + focus ============================

// rows that aren't real buttons still work from the keyboard
document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches('[role="button"]')) {
    e.preventDefault();
    if (!e.repeat) e.target.click();
  }
});

const overlays = $$(".overlay");
const CLOSERS = {
  modal: "modalNo",
  checks: "checksClose",
  statsOv: "statsClose",
  drawer: "drawerClose",
  setup: "setupDone",
  escapeOv: "escapeClose",
};
const layers = [];

function syncOverlays() {
  let back;
  for (let i = layers.length - 1; i >= 0; i--) if (layers[i].el.hidden) back = layers.splice(i, 1)[0].back;
  const opened = overlays.filter((el) => !el.hidden && !layers.some((l) => l.el === el));
  for (const el of opened) layers.push({ el, back: document.activeElement });
  const top = layers.at(-1)?.el;
  // inert keeps Tab inside the top layer
  $("app").inert = !!top;
  overlays.forEach((el) => (el.inert = el !== top));
  if (opened.length) [...top.querySelectorAll("button, input, select")].find((x) => !x.disabled && x.offsetParent)?.focus();
  else if (back?.isConnected) back.focus();
}
const overlayWatch = new MutationObserver(syncOverlays);
overlays.forEach((el) => overlayWatch.observe(el, { attributes: true, attributeFilter: ["hidden"] }));

document.addEventListener("keydown", (e) => {
  const top = layers.at(-1)?.el;
  if (e.key === "Escape" && top) $(CLOSERS[top.id]).click();
  if (e.key === "F8" && !top && state.page === "console") {
    e.preventDefault();
    stepError(e.shiftKey ? -1 : 1);
  }
});
