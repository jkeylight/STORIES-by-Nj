/**
 * Markdown import/export converters (Stage 2 slice 2b, TTD §5.3 subset).
 *
 * Pure functions, no dependencies:
 * - `docJsonToMarkdown` — Tiptap JSON → Markdown (headings, paragraphs,
 *   bold/italic/strike/code/link marks, bullet/ordered/nested lists,
 *   blockquotes, code blocks, hard breaks, horizontal rules).
 * - `markdownToHtml` — Markdown → HTML for `editor.setContent`
 *   (same subset; nested lists are flattened, inline HTML in the source is
 *   escaped, not honoured — deliberate: imported files are untrusted text).
 * - `textToHtml` — plain text → HTML paragraphs.
 *
 * Round-tripping is good-faith, not lossless: exotic formatting degrades.
 */

interface PMMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface PMNodeJson {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  content?: PMNodeJson[];
  marks?: PMMark[];
}

/* ── Export: Tiptap JSON → Markdown ──────────────────────────────────────── */

function markedText(node: PMNodeJson): string {
  const marks = node.marks ?? [];
  const has = (t: string) => marks.find((m) => m.type === t);
  let text = node.text ?? "";
  if (has("code")) {
    return "`" + text.replace(/`/g, "'") + "`";
  }
  text = text
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\*/g, "\\*")
    .replace(/_/g, "\\_")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
  if (has("strike")) text = `~~${text}~~`;
  if (has("italic")) text = `*${text}*`;
  if (has("bold")) text = `**${text}**`;
  const link = has("link");
  if (link) {
    const href = String(link.attrs?.href ?? "");
    if (href) text = `[${text}](${href})`;
  }
  return text;
}

function inlineMd(nodes?: PMNodeJson[]): string {
  if (!nodes) return "";
  return nodes
    .map((n) => {
      if (n.type === "text") return markedText(n);
      if (n.type === "hardBreak") return "  \n";
      return "";
    })
    .join("");
}

function listMd(node: PMNodeJson, ordered: boolean): string {
  const lines: string[] = [];
  (node.content ?? []).forEach((item, idx) => {
    const marker = ordered ? `${idx + 1}.` : "-";
    const childLines: string[] = [];
    for (const child of item.content ?? []) {
      if (child.type === "bulletList" || child.type === "orderedList") {
        const nested = listMd(child, child.type === "orderedList");
        childLines.push(...nested.split("\n").map((l) => "  " + l));
      } else {
        childLines.push(...blockMd(child).split("\n"));
      }
    }
    if (childLines.length === 0) childLines.push("");
    lines.push(`${marker} ${childLines[0]}`);
    for (let i = 1; i < childLines.length; i++) {
      lines.push(childLines[i] ? `  ${childLines[i]}` : "");
    }
  });
  return lines.join("\n");
}

function blockMd(node: PMNodeJson): string {
  switch (node.type) {
    case "paragraph":
      return inlineMd(node.content);
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 1)));
      return `${"#".repeat(level)} ${inlineMd(node.content)}`;
    }
    case "blockquote": {
      const inner = (node.content ?? []).map(blockMd).join("\n\n");
      return inner
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"))
        .join("\n");
    }
    case "codeBlock": {
      const lang = String(node.attrs?.language ?? "");
      const body = (node.content ?? []).map((n) => n.text ?? "").join("");
      return "```" + lang + "\n" + body + "\n```";
    }
    case "bulletList":
      return listMd(node, false);
    case "orderedList":
      return listMd(node, true);
    case "horizontalRule":
      return "---";
    default:
      // Unknown container: keep its inline text rather than dropping it.
      return inlineMd(node.content);
  }
}

/** Convert a Tiptap document JSON (`editor.getJSON()`) to a Markdown string. */
export function docJsonToMarkdown(json: unknown): string {
  const doc = json as PMNodeJson;
  const body = (doc.content ?? []).map(blockMd).join("\n\n");
  return body.trim() ? body.trim() + "\n" : "";
}

/* ── Import: Markdown / plain text → HTML ────────────────────────────────── */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineHtml(text: string): string {
  const codeSpans: string[] = [];
  let t = text.replace(/`([^`]+)`/g, (_m, code: string) => {
    codeSpans.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  t = escapeHtml(t);
  t = t.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_m, label: string, href: string) => `<a href="${href}">${label}</a>`,
  );
  t = t
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/_([^_]+)_/g, "<em>$1</em>");
  t = t.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codeSpans[Number(i)]);
  return t;
}

const RE_BLANK = /^\s*$/;
const RE_FENCE_OPEN = /^\s*```(\w*)\s*$/;
const RE_FENCE_CLOSE = /^\s*```\s*$/;
const RE_HEADING = /^(#{1,6})\s+(.*)$/;
const RE_HR = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const RE_QUOTE = /^\s*>\s?/;
const RE_UL = /^\s*[-*+]\s+/;
const RE_OL = /^\s*\d+[.)]\s+/;

/** Convert a Markdown string to the HTML subset Tiptap ingests via setContent. */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (RE_BLANK.test(line)) {
      i++;
      continue;
    }
    if (RE_FENCE_OPEN.test(line)) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !RE_FENCE_CLOSE.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++; // closing fence (or EOF)
      out.push(`<pre><code>${escapeHtml(buf.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = line.match(RE_HEADING);
    if (heading) {
      const lvl = heading[1].length;
      out.push(`<h${lvl}>${inlineHtml(heading[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }
    if (RE_HR.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }
    if (RE_QUOTE.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote><p>${inlineHtml(buf.join(" ").trim())}</p></blockquote>`);
      continue;
    }
    if (RE_UL.test(line) || RE_OL.test(line)) {
      const ordered = RE_OL.test(line);
      const reItem = ordered ? RE_OL : RE_UL;
      const items: string[] = [];
      while (i < lines.length && reItem.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "");
        items.push(`<li>${inlineHtml(itemText.trim())}</li>`);
        i++;
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    const buf: string[] = [line.trim()];
    i++;
    while (
      i < lines.length &&
      !RE_BLANK.test(lines[i]) &&
      !RE_HEADING.test(lines[i]) &&
      !RE_FENCE_OPEN.test(lines[i]) &&
      !RE_QUOTE.test(lines[i]) &&
      !RE_UL.test(lines[i]) &&
      !RE_OL.test(lines[i]) &&
      !RE_HR.test(lines[i])
    ) {
      buf.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${inlineHtml(buf.join(" "))}</p>`);
  }
  return out.join("\n");
}

/** Convert plain text to HTML paragraphs (blank line = new paragraph). */
export function textToHtml(text: string): string {
  const paras = text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paras.length === 0) return "<p></p>";
  return paras
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/** Make a title safe to use as a file name (Windows-safe, length-capped). */
export function safeFileName(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "document").slice(0, 80);
}
