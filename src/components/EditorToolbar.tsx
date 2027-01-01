import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import {
  Bold,
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Code,
  Download,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Pilcrow,
  Quote,
  Redo2,
  Search,
  SpellCheck,
  Strikethrough,
  Undo2,
  X,
} from "lucide-react";
import { getSearchState } from "@/lib/searchExtension";

/**
 * Writing-surface toolbar + find & replace panel (Stage 2 slice 1).
 * Formatting buttons drive Tiptap commands directly; active/disabled state
 * refreshes on every transaction (typing, selection moves, undo).
 */

interface EditorToolbarProps {
  editor: Editor | null;
  spellcheckOn: boolean;
  onToggleSpellcheck: () => void;
  findOpen: boolean;
  onToggleFind: () => void;
  /** When provided, an Export-as-Markdown button is shown. */
  onExport?: () => void;
}

const btnBase =
  "focus-ring rounded px-1.5 py-1 text-secondary transition-colors duration-200 hover:bg-surface-highlight hover:text-primary disabled:pointer-events-none disabled:opacity-35";
const btnActive = "bg-surface-highlight text-accent";

function Divider() {
  return <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />;
}

interface ToolbarButtonProps {
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}

function ToolbarButton({ title, active, disabled, onClick, children }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active || undefined}
      disabled={disabled}
      // mousedown + preventDefault: never steal focus/selection from the
      // editor (the classic toolbar bug that makes Bold appear dead).
      onMouseDown={(e) => {
        e.preventDefault();
        onClick();
      }}
      className={`${btnBase} ${active ? btnActive : ""}`}
    >
      {children}
    </button>
  );
}

const iconCls = "h-4 w-4";

export function EditorToolbar({
  editor,
  spellcheckOn,
  onToggleSpellcheck,
  findOpen,
  onToggleFind,
  onExport,
}: EditorToolbarProps) {
  // Re-render on every editor transaction so isActive/can() stay current.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const bump = () => setTick((t) => t + 1);
    editor.on("transaction", bump);
    return () => {
      editor.off("transaction", bump);
    };
  }, [editor]);

  if (!editor) return <div className="h-9" aria-hidden="true" />;

  const chain = () => editor.chain().focus();

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex flex-wrap items-center gap-0.5 py-1.5"
    >
      <ToolbarButton
        title="Bold (Ctrl+B)"
        active={editor.isActive("bold")}
        disabled={!editor.can().toggleBold()}
        onClick={() => chain().toggleBold().run()}
      >
        <Bold className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Italic (Ctrl+I)"
        active={editor.isActive("italic")}
        disabled={!editor.can().toggleItalic()}
        onClick={() => chain().toggleItalic().run()}
      >
        <Italic className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Strikethrough"
        active={editor.isActive("strike")}
        disabled={!editor.can().toggleStrike()}
        onClick={() => chain().toggleStrike().run()}
      >
        <Strikethrough className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Inline code"
        active={editor.isActive("code")}
        disabled={!editor.can().toggleCode()}
        onClick={() => chain().toggleCode().run()}
      >
        <Code className={iconCls} />
      </ToolbarButton>

      <Divider />

      <ToolbarButton
        title="Heading 1"
        active={editor.isActive("heading", { level: 1 })}
        onClick={() => chain().setHeading({ level: 1 }).run()}
      >
        <Heading1 className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Heading 2"
        active={editor.isActive("heading", { level: 2 })}
        onClick={() => chain().setHeading({ level: 2 }).run()}
      >
        <Heading2 className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Heading 3"
        active={editor.isActive("heading", { level: 3 })}
        onClick={() => chain().setHeading({ level: 3 }).run()}
      >
        <Heading3 className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Paragraph"
        active={editor.isActive("paragraph")}
        onClick={() => chain().setParagraph().run()}
      >
        <Pilcrow className={iconCls} />
      </ToolbarButton>

      <Divider />

      <ToolbarButton
        title="Bulleted list"
        active={editor.isActive("bulletList")}
        disabled={!editor.can().toggleBulletList()}
        onClick={() => chain().toggleBulletList().run()}
      >
        <List className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Numbered list"
        active={editor.isActive("orderedList")}
        disabled={!editor.can().toggleOrderedList()}
        onClick={() => chain().toggleOrderedList().run()}
      >
        <ListOrdered className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Block quote"
        active={editor.isActive("blockquote")}
        disabled={!editor.can().toggleBlockquote()}
        onClick={() => chain().toggleBlockquote().run()}
      >
        <Quote className={iconCls} />
      </ToolbarButton>

      <Divider />

      <ToolbarButton
        title="Undo (Ctrl+Z)"
        disabled={!editor.can().undo()}
        onClick={() => chain().undo().run()}
      >
        <Undo2 className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Redo (Ctrl+Shift+Z)"
        disabled={!editor.can().redo()}
        onClick={() => chain().redo().run()}
      >
        <Redo2 className={iconCls} />
      </ToolbarButton>

      <Divider />

      <ToolbarButton
        title="Spellcheck"
        active={spellcheckOn}
        onClick={onToggleSpellcheck}
      >
        <SpellCheck className={iconCls} />
      </ToolbarButton>
      <ToolbarButton
        title="Find and replace (Ctrl+H)"
        active={findOpen}
        onClick={onToggleFind}
      >
        <Search className={iconCls} />
      </ToolbarButton>

      {onExport && (
        <>
          <Divider />
          <ToolbarButton
            title="Export document as Markdown (.md)"
            disabled={editor.storage.characterCount.words() === 0}
            onClick={onExport}
          >
            <Download className={iconCls} />
          </ToolbarButton>
        </>
      )}
    </div>
  );
}

/* ── Find & replace panel ────────────────────────────────────────────────── */

interface FindReplacePanelProps {
  editor: Editor;
  onClose: () => void;
}

const inputCls =
  "w-full rounded border border-border bg-surface-highlight px-2 py-1.5 text-xs text-primary outline-none placeholder:text-secondary/60 focus:border-accent/60";
const smallBtn =
  "focus-ring shrink-0 rounded border border-border px-2 py-1 font-mono text-[10px] text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent disabled:pointer-events-none disabled:opacity-35";

export function FindReplacePanel({ editor, onClose }: FindReplacePanelProps) {
  const initial = getSearchState(editor);
  const [findTerm, setFindTerm] = useState(initial.term);
  const [replaceTerm, setReplaceTerm] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(initial.caseSensitive);
  const [ui, setUi] = useState({
    count: initial.results.length,
    current: initial.currentIndex,
  });
  const findInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    findInputRef.current?.focus();
    findInputRef.current?.select();
  }, []);

  useEffect(() => {
    const sync = () => {
      const s = getSearchState(editor);
      setUi((prev) =>
        prev.count === s.results.length && prev.current === s.currentIndex
          ? prev
          : { count: s.results.length, current: s.currentIndex },
      );
    };
    editor.on("transaction", sync);
    return () => {
      editor.off("transaction", sync);
    };
  }, [editor]);

  const applyTerm = (term: string, cs: boolean) => {
    editor.commands.setSearchTerm({ term, caseSensitive: cs });
  };

  const hasTerm = findTerm.length > 0;
  const countLabel = !hasTerm
    ? ""
    : ui.count === 0
      ? "No matches"
      : ui.current >= 0
        ? `${ui.current + 1} of ${ui.count}`
        : `${ui.count} matches`;

  return (
    <div className="mb-2 rounded border border-border bg-surface p-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={findInputRef}
          value={findTerm}
          onChange={(e) => {
            setFindTerm(e.target.value);
            applyTerm(e.target.value, caseSensitive);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              editor.commands.findNext();
            }
            if (e.key === "Escape") onClose();
          }}
          placeholder="Find (plain text)"
          aria-label="Find text"
          className={`${inputCls} max-w-52`}
        />
        <button
          type="button"
          title="Previous match"
          aria-label="Previous match"
          disabled={ui.count === 0}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.commands.findPrevious();
          }}
          className={btnBase}
        >
          <ChevronUp className={iconCls} />
        </button>
        <button
          type="button"
          title="Next match (Enter)"
          aria-label="Next match"
          disabled={ui.count === 0}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.commands.findNext();
          }}
          className={btnBase}
        >
          <ChevronDown className={iconCls} />
        </button>
        <span className="min-w-20 font-mono text-[10px] text-secondary">
          {countLabel}
        </span>
        <label className="flex items-center gap-1 text-[11px] text-secondary select-none">
          <input
            type="checkbox"
            checked={caseSensitive}
            onChange={(e) => {
              setCaseSensitive(e.target.checked);
              applyTerm(findTerm, e.target.checked);
            }}
            className="accent-[#d4a373]"
          />
          <CaseSensitive className="h-3.5 w-3.5" aria-hidden="true" /> Aa
        </label>
        <button
          type="button"
          onClick={onClose}
          className={`${btnBase} ml-auto`}
          title="Close find and replace"
          aria-label="Close find and replace"
        >
          <X className={iconCls} />
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          value={replaceTerm}
          onChange={(e) => setReplaceTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              editor.commands.replaceCurrent(replaceTerm);
            }
            if (e.key === "Escape") onClose();
          }}
          placeholder="Replace with"
          aria-label="Replace with"
          className={`${inputCls} max-w-52`}
        />
        <button
          type="button"
          disabled={ui.count === 0}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.commands.replaceCurrent(replaceTerm);
          }}
          className={smallBtn}
        >
          Replace
        </button>
        <button
          type="button"
          disabled={ui.count === 0}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.commands.replaceAll(replaceTerm);
          }}
          className={smallBtn}
        >
          Replace all
        </button>
        <span className="text-[10px] text-secondary/70">
          Plain text — matches inside one formatting run only.
        </span>
      </div>
    </div>
  );
}
