// PERF GATE — 100k-word document load path (TTD §3.5 / project.md Phase 1).
//
// Builds a deterministic 100,000-word Y.Doc shaped like the Tiptap
// Collaboration fragment the app actually loads ('default' XmlFragment of
// <p> elements), then times the two operations the hard gate covers:
//   encodeStateAsUpdate  — what the throttled doc_state save pays
//   applyUpdate + extract — what relaunch pays on the fast load path
// Gate: decode+extract < 1500ms.
//
// HONEST SCOPE: this runs in Node against the project's own `yjs`, so it
// measures CRDT decode/extract cost only. It does NOT measure WebView
// render or keystroke→paint p95 — those need the real app on Nj's machine
// (see BUILD-AND-HOW-TO.md). A PASS here is necessary, not sufficient.
//
// Usage: node scripts/perf-100k.mjs [wordTarget]
import * as Y from "yjs";

const WORD_TARGET = Number(process.argv[2] ?? 100_000);
const GATE_MS = 1500;
const WORDS_PER_PARAGRAPH = 100;
const WORD_BANK = (
  "the quick brown fox jumps over the lazy dog and runs through the forest " +
  "while the camera slowly pushes in on the temple doorway at dawn light"
).split(" ");

function buildDoc(wordTarget) {
  const ydoc = new Y.Doc();
  const frag = ydoc.getXmlFragment("default");
  let written = 0;
  let paragraph = 0;
  while (written < wordTarget) {
    const wordsInParagraph = Math.min(
      WORDS_PER_PARAGRAPH,
      wordTarget - written,
    );
    const sentences = [];
    for (let i = 0; i < wordsInParagraph; i++) {
      sentences.push(WORD_BANK[(written + i) % WORD_BANK.length]);
    }
    const el = new Y.XmlElement("p");
    const text = new Y.XmlText(sentences.join(" ") + ".");
    el.insert(0, [text]);
    frag.insert(paragraph, [el]);
    paragraph += 1;
    written += wordsInParagraph;
  }
  return ydoc;
}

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

// Build (excluded from the gate — this simulates the saved document).
let t0 = performance.now();
const source = buildDoc(WORD_TARGET);
const sourceText = extractText(source);
const builtMs = performance.now() - t0;
const wordCount = sourceText.trim().split(/\s+/).length;

// Encode = the cost the 10s-throttled doc_state save pays in the app.
t0 = performance.now();
const encoded = Y.encodeStateAsUpdate(source);
const encodeMs = performance.now() - t0;

// Decode + extract = the relaunch fast path the gate covers.
const fresh = new Y.Doc();
t0 = performance.now();
Y.applyUpdate(fresh, encoded);
const loadedText = extractText(fresh);
const loadMs = performance.now() - t0;

const byteIdentical = loadedText === sourceText;
console.log(`words        : ${wordCount.toLocaleString()} (target ${WORD_TARGET.toLocaleString()})`);
console.log(`encoded size : ${(encoded.length / 1024).toFixed(1)} KiB`);
console.log(`build        : ${builtMs.toFixed(1)}ms (excluded from gate)`);
console.log(`encode       : ${encodeMs.toFixed(1)}ms`);
console.log(`decode+extract: ${loadMs.toFixed(1)}ms (gate < ${GATE_MS}ms)`);
console.log(`byte-identical: ${byteIdentical ? "YES" : "NO"}`);

if (!byteIdentical) {
  console.error("PERF FAIL — round-trip text mismatch");
  process.exit(1);
}
if (loadMs >= GATE_MS) {
  console.error("PERF FAIL — decode+extract exceeded the 1.5s gate");
  process.exit(1);
}
console.log("PERF PASS — CRDT load path within gate (WebView/keystroke checks still required on desktop)");
