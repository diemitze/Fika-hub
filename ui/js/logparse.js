// ============================ log parsing ============================

const SPT_LINE = /^\[([^\]]*)\]\[(\w+)\]\[([^\]]+)\] ?(.*)$/;
const BEP_LINE = /^\[(Info|Message|Warning|Error|Fatal|Debug)\s*:\s*([^\]]+?)\s*\] ?(.*)$/;
const HUB = "[Fika Hub]";
const ERR_RE = /\b(error|exception|fatal|failed|failure)\b/i;
const WARN_RE = /\b(warn|warning)\b/i;
const OK_RE = /\b(started|listening|ready|success|loaded)\b/i;
const REQUEST_RE = /\[(Client|WebSocket) Request\]/;
const LEVELS = { warning: "warn", error: "error", fatal: "fatal", critical: "fatal" };

// crashes and failures the Hub reports itself
export const HUB_BAD = /^\[Fika Hub\] .*(exited|didn't|couldn't|failed)/i;

// Seen in every healthy run. The same list lives in logs.rs for crash alerts.
const HARMLESS = [
  [/Trying to reload asset from disk that is not stored on disk/, "Unity complains about a sound buffer. Nothing is broken."],
  [/Failed getting load state of FSB for audio clip/, "A gun sound wasn't loaded yet. Nothing is broken."],
  [
    /custom render path shader needs|invalid pass index|Hidden\/Video|video decode shader|Video shaders not found/,
    "A graphics message from Unity. The headless draws nothing, so it doesn't matter there.",
  ],
  [
    /Error loading \[Fika\.Headless [\d.]+\].*UnityEngine\.PlayerPrefs/,
    "The very last setup step of the headless plugin fails, after everything that matters has run.",
  ],
];

export const harmless = (text) => HARMLESS.find(([re]) => re.test(text))?.[1];

/** Splits a line that starts a log entry. Null for the lines that follow one, like a stack trace. */
export function parseHead(text) {
  if (text.startsWith(HUB)) return { lvl: HUB_BAD.test(text) ? "fatal" : "mine", src: "", msg: text, time: "", hub: true };
  let m = SPT_LINE.exec(text);
  if (m) {
    const src = m[3].split(".").pop();
    return {
      lvl: levelOf(m[2], m[4]),
      src: src === "SptLoggerMiddleware" ? "" : src,
      msg: m[4],
      time: m[1].match(/\d\d:\d\d:\d\d/)?.[0] || "",
    };
  }
  m = BEP_LINE.exec(text);
  return m && { lvl: levelOf(m[1], m[3]), src: m[2], msg: m[3], time: "" };
}

const levelOf = (word, msg) => LEVELS[word.toLowerCase()] || (OK_RE.test(msg) ? "ok" : "");
const bad = (e) => e.lvl === "error" || e.lvl === "fatal";
export const isError = (e) => bad(e) && !e.noise;

// SPT logs a failed request as three entries: the route, the reason and the stack
const joins = (head, prev) =>
  head.lvl === "fatal" &&
  prev.lvl === "fatal" &&
  !prev.hub &&
  (/^\s+at /.test(head.msg) || (/^Error handling request/.test(prev.msg) && !prev.more.length));

let nextId = 1;

/** Adds a raw line to the list. Returns the entry it started, or null when it joined the last one. */
export function addLine(list, text, run) {
  const prev = list.at(-1)?.run === run ? list.at(-1) : null;
  const head = parseHead(text);
  if (head && prev && joins(head, prev)) {
    prev.more.push(head.msg);
    return null;
  }
  if (!head && prev && !prev.loose && !prev.hub && (bad(prev) || prev.lvl === "warn" || !text.trim() || /^(\s|[│┌└─])/.test(text))) {
    prev.more.push(text);
    return null;
  }
  const lvl = ERR_RE.test(text) ? "error" : WARN_RE.test(text) ? "warn" : OK_RE.test(text) ? "ok" : "";
  const e = {
    ...(head || { lvl, src: "", msg: text, time: "", loose: true }),
    id: nextId++,
    text,
    more: [],
    run,
    n: 1,
    request: REQUEST_RE.test(text),
  };
  e.noise = bad(e) ? harmless(text) : undefined;
  list.push(e);
  return e;
}

const body = (e) => e.more.join("\n").trimEnd();

/** Folds the second-newest entry into the one before it when they are the same. */
export function foldRepeat(list) {
  const [a, b] = [list.at(-3), list.at(-2)];
  if (!a || a.run !== b.run || a.hub || a.lvl !== b.lvl || a.src !== b.src || a.msg !== b.msg || body(a) !== body(b)) return null;
  a.n += b.n;
  if (b.time) a.lastTime = b.time;
  b.into = a;
  list.splice(-2, 1);
  return a;
}

export const survivor = (e) => {
  while (e.into) e = e.into;
  return e;
};

export function rawText(e) {
  const rest = body(e);
  return e.text + (rest ? "\n" + rest : "") + (e.n > 1 ? `\n(repeated ${e.n} times)` : "");
}

const FRAMEWORK =
  /^(System|Microsoft|Unity|UnityEngine|HarmonyLib|MonoMod|BepInEx|Il2Cpp\w*|Interop|EFT|Comfort|SPTarkov|SPTushonka|Mono|DMD|Trampoline|TMPro)$/;

/** The first mod a stack trace goes through. Game and framework classes are skipped. */
export function culprit(e) {
  for (const line of e.more) {
    const m = /^\s*at (?:DMD<)?([A-Za-z_][\w.]*)[\w.`<>+]*\s?[([]/.exec(line);
    const parts = m?.[1].split(".") || [];
    if (parts.length > 2 && !FRAMEWORK.test(parts[0])) return parts[0];
  }
  return "";
}

/** What was thrown and where, for errors whose own message says nothing useful. */
export function thrown(e) {
  const type = [e.msg, ...e.more.slice(0, 6)]
    .join("\n")
    .match(/\b\w+Exception\b/g)
    ?.filter((t) => t !== "Il2CppException")
    .pop();
  if (!type) return "";
  const at = e.more
    .map((l) => /^\s*at ([A-Za-z_][\w.]*)/.exec(l)?.[1])
    .find((f) => f?.includes(".") && !/^(System|Microsoft|Interop)\./.test(f));
  return at ? `${type} in ${at.split(".").slice(-2).join(".")}` : type;
}

const base = (p) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop();

// SPT's modloader-* locale strings and BepInEx's chainloader messages, turned into plain advice
const MOD_RULES = [
  [
    /Mod: (.+?) requires: (.+?) version: (.+?)\. Current installed version is: (.+)/,
    (m) => `${m[1]} needs ${m[2]} ${m[3]}, but ${m[4]} is installed.`,
  ],
  [
    /Mod: (.+?) requires: (.+?) to be installed/,
    (m) => `${m[1]} needs ${m[2]}, which isn't installed. This can stop every server mod from loading.`,
  ],
  [/NO MODS WILL BE LOADED/, () => "No server mods were loaded because of the problems above."],
  [/Exception occured while loading a mod at path: (.+)/, (m) => `The mod in ${base(m[1])} threw an error while loading.`],
  [/Mod: (.+?) is not compatible with the current version of SPT\. It was made for SPT: (\S+)/, (m) => `${m[1]} was made for SPT ${m[2]}.`],
  [/requires a minimum SPT version of `(.+?)`/, (m) => `A mod needs at least SPT ${m[1]}.`],
  [/Mod: (.+?) is incompatible with: (.+)/, (m) => `${m[1]} conflicts with ${m[2]}.`],
  [/Mod \((.+?)\) is a client mod/, (m) => `${m[1]} is a client mod sitting in the server mods folder.`],
  [/Mod \((.+?)\) is a pre-4\.0\.0 server mod/, (m) => `${m[1]} is an old pre-4.0 server mod.`],
  [
    /more than one version of: (.+?) mod/,
    (m) => `Two folders in user\\mods both contain ${m[1]}, so neither loads. Remove one of them, they can have different names.`,
  ],
  [/Failed to load mod metadata for: (.+)/, (m) => `${base(m[1])} has no readable mod metadata.`],
  [/Duplicate mod metadata found for mod at path: (.+)/, (m) => `${base(m[1])} has its metadata twice.`],
  [/A folder called: \((.+?)\) exists in your mods folder/, (m) => `${m[1]} was unpacked into the mods folder the wrong way.`],
  [/Cyclic dependency detected/, () => "Two or more mods depend on each other in a loop. The server won't start."],
  [/Could not load \[(.+?)\] because it has missing dependencies: (.+)/, (m) => `${m[1]} needs ${m[2]}.`],
  [/Could not load \[(.+?)\] because it is incompatible with: (.+)/, (m) => `${m[1]} conflicts with ${m[2]}.`],
  [/Skipping \[(.+?)\] because it has a dependency that was not loaded/, (m) => `${m[1]} was skipped because something it needs failed.`],
  [/Error loading \[(.+?)\]/, (m) => `${m[1]} failed to load.`],
];

export function modHint(msg) {
  for (const [re, hint] of MOD_RULES) {
    const r = re.exec(msg);
    if (r) return hint(r);
  }
  return "";
}

const CAUSES = [
  [
    /Failed to bind to address \S+?:(\d+): address already in use/,
    (m) => `Port ${m[1]} is taken, usually by another server that is still running. Close it and launch again.`,
  ],
  [
    /Access to the path '(.+?)' is denied/,
    (m) => `Windows blocked access to ${base(m[1])}. It may be read-only or open in another program.`,
  ],
  [/not enough space on the disk/i, () => "The disk is full."],
  [/OutOfMemoryException/, () => "It ran out of memory."],
  [
    /Could not load file or assembly '([^,']+)/,
    (m) => `${m[1]}.dll is missing or the wrong version. A mod may be incomplete or made for another SPT version.`,
  ],
  [
    /Missing(Method|Field|Member)Exception|TypeLoadException|Could not resolve type/,
    () => "A mod uses something this game or SPT version doesn't have. It was probably made for another version.",
  ],
  [
    /no profile found for sessionId/i,
    () => "The request used a profile this server doesn't have. Check the headless profile ID in Settings.",
  ],
  [
    /Deshuffled body carries an impossible length/,
    () => "The server couldn't read a request. Something is talking to it in the format of another SPT version.",
  ],
  [/Json(Reader|Serialization)?Exception|is an invalid start of/, () => "A JSON file or reply couldn't be read, often a typo in a config."],
];

export function causeHint(e) {
  const all = e.msg + "\n" + e.more.join("\n");
  for (const [re, hint] of CAUSES) {
    const r = re.exec(all);
    if (r) return hint(r);
  }
  return "";
}

/** Groups an error entry with others like it. Null when the entry isn't a problem. */
export function issueOf(e) {
  const hint = modHint(e.msg);
  if (e.noise) return { kind: "noise", key: "noise|" + e.noise, hint: e.noise };
  if (e.hub) return bad(e) ? { kind: "crash", key: e.text, hint: "" } : null;
  if (hint) return { kind: "mod", key: "mod|" + e.msg, hint };
  if (!bad(e)) return null;
  // ids, item names, paths and numbers vary between repeats of the same problem
  const norm = e.msg.replace(/\S*\d\S*|\S*[_\\]\S*|\S*\/\S*\d\S*/g, "*");
  return { kind: e.lvl === "fatal" ? "fatal" : "error", key: [e.src, norm, thrown(e)].join("|"), hint: "" };
}
