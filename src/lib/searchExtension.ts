import { Extension } from "@tiptap/core";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";

/**
 * Find & replace for the writing surface (Stage 2).
 *
 * No `@tiptap/extension-search` exists for v3 (checked npm + the installed
 * `@tiptap/extensions` exports), so this is a small hand-rolled extension on
 * `@tiptap/pm` — no new dependency. Matches are plain-text (no regex) and are
 * found per text node, so a term spanning a formatting boundary (e.g. half
 * bold) will not match — acceptable v1 limitation, recorded in CDD.
 *
 * All edits go through ordinary ProseMirror transactions, so Yjs sync,
 * undo, and persistence behave exactly like typing.
 */

export interface SearchResult {
  from: number;
  to: number;
}

interface SearchPluginState {
  term: string;
  caseSensitive: boolean;
  results: SearchResult[];
  currentIndex: number;
  decorations: DecorationSet;
}

interface SearchMeta {
  term?: string;
  caseSensitive?: boolean;
  currentIndex?: number;
}

const searchPluginKey = new PluginKey<SearchPluginState>("stories-search");

/** Scan every text node in the doc for plain-text matches (non-overlapping). */
export function findMatches(
  doc: PMNode,
  term: string,
  caseSensitive: boolean,
): SearchResult[] {
  const results: SearchResult[] = [];
  if (!term) return results;
  const needle = caseSensitive ? term : term.toLowerCase();
  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      const haystack = caseSensitive ? node.text : node.text.toLowerCase();
      let i = haystack.indexOf(needle);
      while (i !== -1) {
        results.push({ from: pos + i, to: pos + i + needle.length });
        i = haystack.indexOf(needle, i + Math.max(1, needle.length));
      }
    }
    return true;
  });
  return results;
}

function buildDecorations(
  doc: PMNode,
  results: SearchResult[],
  currentIndex: number,
): DecorationSet {
  const decos = results.map((r, i) =>
    Decoration.inline(r.from, r.to, {
      class:
        i === currentIndex
          ? "search-match search-match-current"
          : "search-match",
    }),
  );
  return DecorationSet.create(doc, decos);
}

/** Replace [from,to) with text, or delete the range when text is empty
 *  (schema.text("") throws — empty text nodes are not allowed). */
function applyReplacement(
  tr: Transaction,
  from: number,
  to: number,
  replacement: string,
  schema: Schema,
) {
  if (replacement.length === 0) tr.delete(from, to);
  else tr.replaceWith(from, to, schema.text(replacement));
}

function clampIndex(index: number, length: number): number {
  if (length === 0) return -1;
  if (index < 0) return 0;
  if (index > length - 1) return length - 1;
  return index;
}

/** Read the current search state (for the panel UI). Safe when unmounted. */
export function getSearchState(editor: {
  state: EditorState;
}): SearchPluginState {
  const state = searchPluginKey.getState(editor.state);
  return (
    state ?? {
      term: "",
      caseSensitive: false,
      results: [],
      currentIndex: -1,
      decorations: DecorationSet.empty,
    }
  );
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    storiesSearch: {
      /** Set the search term (and optionally case sensitivity). */
      setSearchTerm: (attrs: {
        term: string;
        caseSensitive?: boolean;
      }) => ReturnType;
      /** Jump to the next match at/after the cursor (wraps). */
      findNext: () => ReturnType;
      /** Jump to the previous match before the cursor (wraps). */
      findPrevious: () => ReturnType;
      /** Replace the current match, then jump to the following match. */
      replaceCurrent: (replacement: string) => ReturnType;
      /** Replace every match in a single transaction. */
      replaceAll: (replacement: string) => ReturnType;
    };
  }
}

export const Search = Extension.create({
  name: "stories-search",

  addProseMirrorPlugins() {
    return [
      new Plugin<SearchPluginState>({
        key: searchPluginKey,
        state: {
          init: (_config, _state) => ({
            term: "",
            caseSensitive: false,
            results: [],
            currentIndex: -1,
            decorations: DecorationSet.empty,
          }),
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(searchPluginKey) as SearchMeta | undefined;
            const termChanged = meta?.term !== undefined;
            const csChanged = meta?.caseSensitive !== undefined;
            const term = termChanged ? (meta.term as string) : prev.term;
            const caseSensitive = csChanged
              ? (meta.caseSensitive as boolean)
              : prev.caseSensitive;

            let results = prev.results;
            let currentIndex = prev.currentIndex;
            if (tr.docChanged || termChanged || csChanged) {
              results = findMatches(newState.doc, term, caseSensitive);
              if (termChanged || csChanged) {
                // Start at the first match at/after the cursor.
                const idx = results.findIndex(
                  (r) => r.from >= newState.selection.to,
                );
                currentIndex = idx === -1 ? (results.length ? 0 : -1) : idx;
              } else {
                currentIndex = clampIndex(currentIndex, results.length);
              }
            }
            if (meta?.currentIndex !== undefined) {
              currentIndex = clampIndex(meta.currentIndex, results.length);
            }

            const unchanged =
              results === prev.results &&
              currentIndex === prev.currentIndex &&
              term === prev.term &&
              caseSensitive === prev.caseSensitive;
            if (unchanged) return prev;

            return {
              term,
              caseSensitive,
              results,
              currentIndex,
              decorations: buildDecorations(
                newState.doc,
                results,
                currentIndex,
              ),
            };
          },
        },
        props: {
          decorations(state) {
            return searchPluginKey.getState(state)?.decorations;
          },
        },
      }),
    ];
  },

  addCommands() {
    return {
      setSearchTerm:
        ({ term, caseSensitive }) =>
        ({ tr, dispatch }) => {
          if (!dispatch) return false;
          const meta: SearchMeta = { term };
          if (caseSensitive !== undefined) meta.caseSensitive = caseSensitive;
          tr.setMeta(searchPluginKey, meta);
          dispatch(tr);
          return true;
        },

      findNext:
        () =>
        ({ editor, dispatch }) => {
          if (!dispatch) return false;
          const state = getSearchState(editor);
          if (state.results.length === 0) return false;
          const selTo = editor.state.selection.to;
          let idx = state.results.findIndex((r) => r.from >= selTo);
          if (idx === -1) idx = 0; // wrap
          const match = state.results[idx];
          const tr = editor.state.tr
            .setSelection(
              TextSelection.create(editor.state.doc, match.from, match.to),
            )
            .setMeta(
              searchPluginKey,
              { currentIndex: idx } satisfies SearchMeta,
            );
          tr.scrollIntoView();
          dispatch(tr);
          return true;
        },

      findPrevious:
        () =>
        ({ editor, dispatch }) => {
          if (!dispatch) return false;
          const state = getSearchState(editor);
          if (state.results.length === 0) return false;
          const selFrom = editor.state.selection.from;
          let idx = -1;
          for (let i = state.results.length - 1; i >= 0; i--) {
            if (state.results[i].to <= selFrom) {
              idx = i;
              break;
            }
          }
          if (idx === -1) idx = state.results.length - 1; // wrap
          const match = state.results[idx];
          const tr = editor.state.tr
            .setSelection(
              TextSelection.create(editor.state.doc, match.from, match.to),
            )
            .setMeta(
              searchPluginKey,
              { currentIndex: idx } satisfies SearchMeta,
            );
          tr.scrollIntoView();
          dispatch(tr);
          return true;
        },

      replaceCurrent:
        (replacement) =>
        ({ editor, dispatch }) => {
          if (!dispatch) return false;
          const state = getSearchState(editor);
          const idx = state.currentIndex;
          if (idx < 0 || idx >= state.results.length) return false;
          const match = state.results[idx];
          const tr = editor.state.tr;
          applyReplacement(tr, match.from, match.to, replacement, editor.schema);
          // Work out where the following match now sits in the new doc.
          const resultsAfter = findMatches(
            tr.doc,
            state.term,
            state.caseSensitive,
          );
          let nextIdx = resultsAfter.findIndex(
            (r) => r.from >= match.from + replacement.length,
          );
          if (nextIdx === -1) nextIdx = resultsAfter.length ? 0 : -1;
          if (nextIdx >= 0) {
            const next = resultsAfter[nextIdx];
            tr.setSelection(TextSelection.create(tr.doc, next.from, next.to));
          } else {
            tr.setSelection(
              TextSelection.create(
                tr.doc,
                Math.min(match.from + replacement.length, tr.doc.content.size),
              ),
            );
          }
          tr.setMeta(searchPluginKey, {
            currentIndex: nextIdx,
          } satisfies SearchMeta);
          tr.scrollIntoView();
          dispatch(tr);
          return true;
        },

      replaceAll:
        (replacement) =>
        ({ editor, dispatch }) => {
          if (!dispatch) return false;
          const state = getSearchState(editor);
          if (state.results.length === 0) return false;
          const tr = editor.state.tr;
          // Descending order: replacing later ranges first keeps every
          // earlier (from,to) position valid in the evolving document.
          for (let i = state.results.length - 1; i >= 0; i--) {
            const r = state.results[i];
            applyReplacement(tr, r.from, r.to, replacement, editor.schema);
          }
          const first = state.results[0];
          tr.setSelection(
            TextSelection.create(
              tr.doc,
              Math.min(first.from + replacement.length, tr.doc.content.size),
            ),
          );
          tr.setMeta(searchPluginKey, {
            currentIndex: -1,
          } satisfies SearchMeta);
          dispatch(tr);
          return true;
        },
    };
  },
});
