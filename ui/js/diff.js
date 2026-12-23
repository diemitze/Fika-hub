import { esc } from "./helpers.js";

// ============================ diff ============================

/// Line diff via LCS on the middle part, after trimming the shared head and tail.
function diffLines(a, b) {
  const A = a.split("\n"),
    B = b.split("\n");
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length,
    eb = B.length;
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) {
    ea--;
    eb--;
  }
  const out = A.slice(0, s).map((t) => ["=", t]);
  const n = ea - s,
    m = eb - s;
  if (n * m > 4e6) {
    // too big to align, a plain before/after is still readable
    A.slice(s, ea).forEach((t) => out.push(["-", t]));
    B.slice(s, eb).forEach((t) => out.push(["+", t]));
  } else {
    const L = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        L[i * (m + 1) + j] =
          A[s + i] === B[s + j] ? L[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(L[(i + 1) * (m + 1) + j], L[i * (m + 1) + j + 1]);
    let i = 0,
      j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[s + i] === B[s + j]) {
        out.push(["=", A[s + i]]);
        i++;
        j++;
      } else if (j < m && (i === n || L[i * (m + 1) + j + 1] > L[(i + 1) * (m + 1) + j])) {
        out.push(["+", B[s + j]]);
        j++;
      } else {
        out.push(["-", A[s + i]]);
        i++;
      }
    }
  }
  A.slice(ea).forEach((t) => out.push(["=", t]));
  return out;
}

export function diffHtml(oldText, newText) {
  if (oldText === newText) return `<div class="empty">No differences.</div>`;
  const ops = diffLines(oldText, newText);
  const html = [];
  const CTX = 3;
  for (let k = 0; k < ops.length; k++) {
    const [op, t] = ops[k];
    if (op !== "=") {
      html.push(`<div class="${op === "+" ? "add" : "del"}">${op} ${esc(t)}</div>`);
      continue;
    }
    // collapse long unchanged stretches, keep a few lines around each change
    let e = k;
    while (e < ops.length && ops[e][0] === "=") e++;
    const runLen = e - k;
    const head = k === 0 ? 0 : CTX,
      tail = e === ops.length ? 0 : CTX;
    if (runLen > head + tail + 2) {
      for (let x = k; x < k + head; x++) html.push(`<div class="same">  ${esc(ops[x][1])}</div>`);
      html.push(`<div class="skip">${runLen - head - tail} unchanged lines</div>`);
      for (let x = e - tail; x < e; x++) html.push(`<div class="same">  ${esc(ops[x][1])}</div>`);
    } else {
      for (let x = k; x < e; x++) html.push(`<div class="same">  ${esc(ops[x][1])}</div>`);
    }
    k = e - 1;
  }
  return `<div class="diff">${html.join("")}</div>`;
}
