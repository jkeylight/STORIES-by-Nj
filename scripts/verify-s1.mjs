// S1 GATE — CRDT round-trip verification.
//
// Proves BOTH load paths against the live SQLite DB written by the Tauri app:
//   Path A: materialized doc_state      (fast load)
//   Path B: replay of doc_updates log   (fallback when state is missing/stale)
// Both are decoded with the project's own `yjs` — the exact same code paths
// crdt.ts uses on relaunch — and compared byte-for-byte against what was
// typed before the process was killed.
//
// Usage: node scripts/verify-s1.mjs <path-to-stories.db> "<expected text>"
import { DatabaseSync } from "node:sqlite";
import * as Y from "yjs";

const [dbPath, expected] = process.argv.slice(2);
if (!dbPath || expected === undefined) {
  console.error('usage: node scripts/verify-s1.mjs <db> "<expected text>"');
  process.exit(2);
}

let failures = 0;
const fail = (msg) => {
  console.error(`  FAIL — ${msg}`);
  failures++;
};

const toBytes = (raw) => {
  if (raw instanceof Uint8Array) return raw;
  if (typeof raw === "string") return Uint8Array.from(JSON.parse(raw));
  if (Array.isArray(raw)) return Uint8Array.from(raw);
  throw new Error(`unexpected blob type: ${typeof raw}`);
};

// Extract text from the Collaboration fragment ('default' field).
function extractText(ydoc) {
  const frag = ydoc.getXmlFragment("default");
  const blocks = [];
  for (const child of frag.toArray()) {
    if (child instanceof Y.XmlText) {
      blocks.push(child.toString());
    } else if (child instanceof Y.XmlElement) {
      let inner = "";
      for (const c of child.toArray()) {
        if (c instanceof Y.XmlText) inner += c.toString();
      }
      blocks.push(inner);
    }
  }
  return blocks.join("\n");
}

const db = new DatabaseSync(dbPath, { readOnly: true });

const stateRow = db
  .prepare(
    "SELECT state, updated_at FROM doc_state ORDER BY updated_at DESC LIMIT 1",
  )
  .get();
const updateRows = db
  .prepare('SELECT seq, "update" FROM doc_updates ORDER BY seq')
  .all();

console.log(`db          : ${dbPath}`);
console.log(`doc_state   : ${stateRow ? "present" : "MISSING"}`);
console.log(`doc_updates : ${updateRows.length} row(s)`);
console.log(`expected    : ${JSON.stringify(expected)}`);

// ── Path A: materialized state ──────────────────────────────────────────────
if (stateRow) {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, toBytes(stateRow.state));
  const text = extractText(ydoc);
  console.log(`  A (state)   : ${JSON.stringify(text)}`);
  if (text !== expected) fail("state-derived text differs from expected");
  else console.log("  A (state)   : PASS — byte-identical");
} else {
  fail("no doc_state row — fast-load path never persisted");
}

// ── Path B: replay of the append-only log ───────────────────────────────────
if (updateRows.length < 1) {
  fail("doc_updates empty — the history half is missing");
} else {
  const ydoc = new Y.Doc();
  for (const r of updateRows) Y.applyUpdate(ydoc, toBytes(r.update));
  const text = extractText(ydoc);
  console.log(`  B (replay)  : ${JSON.stringify(text)}`);
  if (text !== expected) fail("replay-derived text differs from expected");
  else console.log("  B (replay)  : PASS — byte-identical");
}

if (failures > 0) {
  console.error(`S1 FAIL — ${failures} check(s) failed`);
  process.exit(1);
}
console.log("S1 PASS — both load paths byte-identical after kill");
process.exit(0);
