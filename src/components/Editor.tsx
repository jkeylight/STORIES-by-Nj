import { useEffect } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Collaboration } from "@tiptap/extension-collaboration";
import { CharacterCount } from "@tiptap/extensions";
import type * as Y from "yjs";

interface EditorProps {
  /** The Y.Doc opened by crdt.ts — Collaboration binds directly to it. */
  ydoc: Y.Doc;
  /** Fires on every edit; drives the footer character count. */
  onChange?: (chars: number) => void;
  /** Fires only on transactions that change the document (real typing);
   *  drives focus-mode breathing, which must dim only while typing. */
  onActivity?: () => void;
}

/**
 * The writing surface. The Yjs fragment is the single source of truth —
 * no `content` prop, no local history.
 */
export function Editor({ ydoc, onChange, onActivity }: EditorProps) {
  const editor = useEditor({
    extensions: [
      // undoRedo OFF — ratified: StarterKit history corrupts undo under Yjs.
      // Collaboration registers its own undo/redo commands + Mod-z/Shift-Mod-z
      // backed by yUndoPlugin (y-protocols UndoManager), verified in 3.35.4.
      StarterKit.configure({ undoRedo: false }),
      Collaboration.configure({ document: ydoc }),
      CharacterCount,
    ],
    autofocus: "end",
    editorProps: {
      attributes: {
        class: "editor-surface",
        "aria-label": "Writing surface",
        spellcheck: "false",
      },
    },
  });

  // Character count is reported from an EFFECT, never from `onUpdate`.
  // With a persisted (non-empty) document, Collaboration syncs the fragment
  // during useEditor's render pass — an `onUpdate` handler would then call
  // setChars(App) while Editor is rendering, which React rejects with
  // "Cannot update a component while rendering a different component".
  useEffect(() => {
    if (!editor) return;
    const report = () =>
      onChange?.(editor.storage.characterCount.characters());
    report(); // initial count for an already-populated document
    editor.on("update", report);
    return () => {
      editor.off("update", report);
    };
  }, [editor, onChange]);

  // Typing activity for focus-mode breathing. Subscribed from an effect for
  // the same render-phase reason as the character count above, and gated on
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

  return <EditorContent editor={editor} />;
}
