import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Collaboration } from "@tiptap/extension-collaboration";
import { CharacterCount } from "@tiptap/extensions";
import type * as Y from "yjs";
import { Search } from "@/lib/searchExtension";
import { docJsonToMarkdown } from "@/lib/markdown";
import { EditorToolbar, FindReplacePanel } from "./EditorToolbar";

/** One heading in the document outline (sidebar navigation). */
export interface OutlineItem {
  level: number;
  text: string;
  /** ProseMirror position just inside the heading node. */
  pos: number;
}

interface EditorProps {
  /** The Y.Doc opened by crdt.ts — Collaboration binds directly to it. */
  ydoc: Y.Doc;
  /** Fires on every edit with (words, chars); drives the footer stats. */
  onChange?: (words: number, chars: number) => void;
  /** Fires only on transactions that change the document (real typing);
   *  drives focus-mode breathing, which must dim only while typing. */
  onActivity?: () => void;
  /** Fires when the heading outline changes; drives sidebar navigation. */
  onOutline?: (items: OutlineItem[]) => void;
  /** Receives a jump-to-position function for outline clicks (null on unmount). */
  onRegisterJump?: (fn: ((pos: number) => void) | null) => void;
  /** HTML to load into this editor once on mount (file import, Stage 2 slice 2b). */
  importHtml?: string | null;
  /** Fires after importHtml has been applied (App clears its pending state). */
  onImported?: () => void;
  /** Toolbar Export button hands App the document converted to Markdown. */
  onExportMarkdown?: (markdown: string) => void;
}

/**
 * The writing surface. The Yjs fragment is the single source of truth —
 * no `content` prop, no local history.
 */
export function Editor({ ydoc, onChange, onActivity, onOutline, onRegisterJump, importHtml, onImported, onExportMarkdown }: EditorProps) {
  const [spellcheckOn, setSpellcheckOn] = useState(true);
  const [findOpen, setFindOpen] = useState(false);

  const editor = useEditor({
    extensions: [
      // undoRedo OFF — ratified: StarterKit history corrupts undo under Yjs.
      // Collaboration registers its own undo/redo commands + Mod-z/Shift-Mod-z
      // backed by yUndoPlugin (y-protocols UndoManager), verified in 3.35.4.
      StarterKit.configure({ undoRedo: false }),
      Collaboration.configure({ document: ydoc }),
      CharacterCount,
      Search,
    ],
    autofocus: "end",
    editorProps: {
      attributes: {
        class: "editor-surface",
        "aria-label": "Writing surface",
        // Native WebView2 spellcheck (Stage 2); toggle lives in the toolbar.
        spellcheck: "true",
      },
    },
  });

  // Word/character counts are reported from an EFFECT, never from `onUpdate`.
  // With a persisted (non-empty) document, Collaboration syncs the fragment
  // during useEditor's render pass — an `onUpdate` handler would then call
  // setChars(App) while Editor is rendering, which React rejects with
  // "Cannot update a component while rendering a different component".
  useEffect(() => {
    if (!editor) return;
    const report = () =>
      onChange?.(
        editor.storage.characterCount.words(),
        editor.storage.characterCount.characters(),
      );
    report(); // initial counts for an already-populated document
    editor.on("update", report);
    return () => {
      editor.off("update", report);
    };
  }, [editor, onChange]);

  // Typing activity for focus-mode breathing. Subscribed from an effect for
  // the same render-phase reason as the counts above, and gated on
  // docChanged so selection moves / cursor placement don't count as typing.
  useEffect(() => {
    if (!editor || !onActivity) return;
    const reportActivity = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) onActivity();
    };
    editor.on("update", reportActivity);
    return () => {
      editor.off("update", reportActivity);
    };
  }, [editor, onActivity]);

  // Heading outline for sidebar navigation. Reported from an effect (same
  // render-phase reason as the counts); only fires when the list changes.
  useEffect(() => {
    if (!editor || !onOutline) return;
    let last = "";
    const report = () => {
      const items: OutlineItem[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "heading") {
          const text = node.textContent.trim();
          items.push({
            level: Number(node.attrs.level ?? 1),
            text: text || "(empty heading)",
            pos: pos + 1,
          });
          return false;
        }
        return true;
      });
      const key = JSON.stringify(items);
      if (key !== last) {
        last = key;
        onOutline(items);
      }
    };
    report();
    editor.on("update", report);
    return () => {
      editor.off("update", report);
    };
  }, [editor, onOutline]);

  // Outline clicks: App registers here to get a jump function bound to this
  // editor instance; cleared on unmount so stale editors are never called.
  useEffect(() => {
    if (!editor || !onRegisterJump) return;
    onRegisterJump((pos) => {
      editor.chain().setTextSelection(pos).scrollIntoView().run();
    });
    return () => onRegisterJump(null);
  }, [editor, onRegisterJump]);

  // File import: load converted HTML once when this editor mounts for a
  // freshly created document. setContent on the Collaboration editor syncs
  // into the Yjs fragment like typing does, so it persists via the CRDT layer.
  const appliedImportRef = useRef<string | null>(null);
  useEffect(() => {
    if (!editor || !importHtml) return;
    if (appliedImportRef.current === importHtml) return;
    appliedImportRef.current = importHtml;
    editor.commands.setContent(importHtml);
    onImported?.();
  }, [editor, importHtml, onImported]);

  // Ctrl+F / Ctrl+H inside the editor toggles find & replace.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "h" || k === "f") {
        e.preventDefault();
        setFindOpen((o) => !o);
      }
    };
    dom.addEventListener("keydown", onKey);
    return () => dom.removeEventListener("keydown", onKey);
  }, [editor]);

  const toggleSpellcheck = () => {
    if (!editor) return;
    const next = !spellcheckOn;
    editor.view.dom.setAttribute("spellcheck", String(next));
    setSpellcheckOn(next);
  };

  return (
    <div>
      <div className="sticky top-0 z-20 bg-background/95 backdrop-blur-sm">
        <EditorToolbar
          editor={editor}
          spellcheckOn={spellcheckOn}
          onToggleSpellcheck={toggleSpellcheck}
          findOpen={findOpen}
          onToggleFind={() => setFindOpen((o) => !o)}
          onExport={
            editor && onExportMarkdown
              ? () => onExportMarkdown(docJsonToMarkdown(editor.getJSON()))
              : undefined
          }
        />
        {findOpen && editor && (
          <FindReplacePanel editor={editor} onClose={() => setFindOpen(false)} />
        )}
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
