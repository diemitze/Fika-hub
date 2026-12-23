import { $, $$, invoke, state } from "./core.js";
import { bytes, call, confirmBox, esc, toast } from "./helpers.js";
import { plural } from "./launch.js";
import { leaveDirty, openConfig } from "./configs.js";
import { when } from "./history.js";
import { diffHtml } from "./diff.js";

// ============================ snapshots + file history ============================

function openDrawer(title, html) {
  $("drawerTitle").textContent = title;
  $("drawerBody").innerHTML = html;
  $("drawer").hidden = false;
}
$("drawerClose").onclick = () => ($("drawer").hidden = true);

const CHANGE_TEXT = { changed: "Changed", missing: "Deleted since", added: "New since" };

async function openSnapshots(selectId) {
  const root = state.cfg.root;
  if (!root) return;
  const label = $$("#cfgRoots button").find((b) => b.dataset.root === root)?.textContent || root;
  const snaps = await invoke("snapshot_list", { root }).catch(() => []);
  openDrawer(
    `Snapshots · ${label} configs`,
    `<div class="drawer-side">
      <div class="snap-new"><input class="text-in" id="snapName" placeholder="Name, e.g. Before SVM tweak"><button class="primary sm" id="snapTake">Take</button></div>
      <div id="snapList">${
        snaps.length
          ? snaps
              .map(
                (s) =>
                  `<div class="pick" data-snap="${s.id}" role="button" tabindex="0"><b>${esc(s.name)}</b><small>${when(s.created)} · ${s.files.length} files</small></div>`,
              )
              .join("")
          : `<div class="empty">No snapshots yet. Take one before changing a lot of settings.</div>`
      }</div>
    </div><div class="drawer-main" id="snapMain"><div class="empty">Pick a snapshot to compare it with the files as they are now.</div></div>`,
  );
  $("snapTake").onclick = async () => {
    $("snapTake").disabled = true;
    try {
      const s = await invoke("snapshot_create", { root, name: $("snapName").value });
      toast(`Saved ${s.files.length} files`);
      openSnapshots(s.id);
    } catch (e) {
      toast(String(e), true);
      $("snapTake").disabled = false;
    }
  };
  $$("[data-snap]").forEach(
    (el) =>
      (el.onclick = () =>
        showSnapshot(
          root,
          snaps.find((s) => s.id === el.dataset.snap),
        )),
  );
  const pre = snaps.find((s) => s.id === selectId);
  if (pre) showSnapshot(root, pre);
}

let snapSeq = 0,
  diffSeq = 0;
async function showSnapshot(root, snap) {
  const main = $("snapMain");
  if (!main) return;
  const seq = ++snapSeq;
  const stale = () => seq !== snapSeq || !main.isConnected;
  $$("[data-snap]").forEach((el) => el.classList.toggle("sel", el.dataset.snap === snap.id));
  main.innerHTML = `<div class="empty">Comparing…</div>`;
  let changes;
  try {
    changes = await invoke("snapshot_compare", { root, id: snap.id });
  } catch (e) {
    if (!stale()) main.innerHTML = `<div class="empty">${esc(e)}</div>`;
    return;
  }
  if (stale()) return;
  const restorable = changes.filter((c) => c.status !== "added");
  main.innerHTML = `<div class="drawer-bar"><b>${esc(snap.name)}</b><span class="muted small">${when(snap.created)}</span><div class="spacer"></div>
      <button class="ghost sm" id="snapDel">Delete</button>
      <button class="primary sm" id="snapRestoreAll" ${restorable.length ? "" : "disabled"}>Restore ${restorable.length ? plural(restorable.length, "file") : "nothing"}</button></div>
    ${
      changes.length
        ? changes
            .map(
              (c) =>
                `<div class="change" data-rel="${esc(c.rel)}" data-status="${c.status}" role="button" tabindex="0"><span>${esc(c.rel)}</span><i class="mod-tag ${c.status === "changed" ? "warn" : c.status === "missing" ? "bad" : ""}">${CHANGE_TEXT[c.status]}</i></div>`,
            )
            .join("")
        : `<div class="empty">Everything matches this snapshot.</div>`
    }
    <div id="snapDiff"></div>`;
  $("snapDel").onclick = async () => {
    if (!(await confirmBox("Delete snapshot?", `${snap.name} is removed for good. Your current configs aren't touched.`, "Delete"))) return;
    await call("snapshot_delete", { root, id: snap.id }).catch(() => {});
    openSnapshots();
  };
  $("snapRestoreAll").onclick = async () => {
    if (
      !(await confirmBox(
        "Restore snapshot?",
        `${plural(restorable.length, "file")} ${restorable.length === 1 ? "goes" : "go"} back to how they were in "${snap.name}". Each current file is backed up first. Files added since stay as they are.`,
        "Restore",
      ))
    )
      return;
    await restoreSnap(
      root,
      snap,
      null,
      restorable.map((c) => c.rel),
    );
  };
  $$(".change").forEach(
    (el) =>
      (el.onclick = async () => {
        $$(".change").forEach((x) => x.classList.toggle("sel", x === el));
        const rel = el.dataset.rel,
          st = el.dataset.status;
        const seq = ++diffSeq;
        const old = st === "added" ? "" : await invoke("snapshot_read", { root, id: snap.id, rel }).catch(() => "");
        const now = st === "missing" ? "" : (await invoke("config_read", { root, rel }).catch(() => ({ text: "" }))).text;
        if (seq !== diffSeq || !el.isConnected) return;
        $("snapDiff").innerHTML =
          `<div class="drawer-bar"><b>${esc(rel)}</b><span class="muted small">red is the snapshot, green is now</span><div class="spacer"></div>
        ${st !== "added" ? `<button class="ghost sm" id="snapRestoreOne">Restore this file</button>` : ""}</div>${diffHtml(old, now)}`;
        const one = $("snapRestoreOne");
        if (one) one.onclick = () => restoreSnap(root, snap, [rel]);
      }),
  );
}

async function restoreSnap(root, snap, only, restored = only) {
  const hitsOpen = state.cfg.openRoot === root && restored.includes(state.cfg.open);
  if (hitsOpen && !(await leaveDirty())) return;
  try {
    const n = await invoke("snapshot_restore", { root, id: snap.id, only });
    toast(n ? `Restored ${plural(n, "file")}` : "Already matched");
    if (state.status?.server.running && root === "server") toast("Restart the server for server configs to apply");
  } catch (e) {
    toast(String(e), true);
  }
  if (hitsOpen) openConfig(state.cfg.open);
  showSnapshot(root, snap);
}
$("cfgSnapBtn").onclick = () => openSnapshots();

async function openFileHistory() {
  const root = state.cfg.openRoot,
    rel = state.cfg.open;
  if (!rel) return;
  const [baks, snaps] = await Promise.all([
    invoke("config_backups", { root, rel }).catch(() => []),
    invoke("snapshot_list", { root }).catch(() => []),
  ]);
  const inSnaps = snaps.filter((s) => s.files.includes(rel));
  const items = [
    ...baks.map((b) => ({
      key: "b:" + b.name,
      title: when(b.saved),
      sub: `Before a save · ${bytes(b.size)}`,
      load: () => invoke("config_backup_read", { root, rel, name: b.name }),
    })),
    ...inSnaps.map((s) => ({
      key: "s:" + s.id,
      title: s.name,
      sub: `Snapshot · ${when(s.created)}`,
      load: () => invoke("snapshot_read", { root, id: s.id, rel }),
    })),
  ];
  openDrawer(
    `History · ${rel.split("\\").pop()}`,
    `<div class="drawer-side">${
      items.length
        ? items
            .map((it) => `<div class="pick" data-hist="${esc(it.key)}" role="button" tabindex="0"><b>${esc(it.title)}</b><small>${esc(it.sub)}</small></div>`)
            .join("")
        : `<div class="empty">No earlier versions. One is kept each time you save here.</div>`
    }</div>
    <div class="drawer-main" id="histMain"><div class="empty">Pick a version to compare it with what's in the editor.</div></div>`,
  );
  $$("[data-hist]").forEach(
    (el) =>
      (el.onclick = async () => {
        $$("[data-hist]").forEach((x) => x.classList.toggle("sel", x === el));
        const it = items.find((x) => x.key === el.dataset.hist);
        const seq = ++diffSeq;
        const stale = () => seq !== diffSeq || !el.isConnected;
        let text;
        try {
          text = await it.load();
        } catch (e) {
          if (!stale()) $("histMain").innerHTML = `<div class="empty">${esc(e)}</div>`;
          return;
        }
        if (stale()) return;
        $("histMain").innerHTML =
          `<div class="drawer-bar"><b>${esc(it.title)}</b><span class="muted small">red is this version, green is the editor</span><div class="spacer"></div>
        <button class="primary sm" id="histLoad">Load into editor</button></div>${diffHtml(text, $("cfgText").value)}`;
        $("histLoad").onclick = () => {
          if (state.cfg.readOnly) return toast("This file is read-only here", true);
          // lands as an unsaved edit, so nothing changes on disk until Save
          $("cfgText").value = text;
          $("cfgText").oninput();
          $("drawer").hidden = true;
          toast("Loaded. Save to keep it, Revert to drop it");
        };
      }),
  );
}
$("cfgHistBtn").onclick = openFileHistory;
