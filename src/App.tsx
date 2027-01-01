import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useLenis } from "./lib/lenis";
import {
  createBackup,
  createDocument,
  createProject,
  duplicateDocument,
  duplicateProject,
  ensureAutoBackup,
  ensureSceneForProject,
  ensureSeedDocument,
  exportsDir,
  listBackups,
  listDeletedDocuments,
  listDeletedProjects,
  listDocuments,
  listProjects,
  moveDocument,
  permanentDeleteDocument,
  permanentDeleteProject,
  pruneBackups,
  renameDocument,
  renameProject,
  restoreDocument,
  restoreProject,
  searchDocuments,
  setDocumentArchived,
  setDocumentFolder,
  setProjectArchived,
  setProjectDescription,
  stageRestore,
  touchProject,
  trashDocument,
  trashProject,
  writeExportFile,
  type BackupInfo,
  type DocumentInfo,
  type DocumentType,
  type ProjectInfo,
} from "./lib/db";
import { markdownToHtml, safeFileName, textToHtml } from "./lib/markdown";
import { openPath } from "@tauri-apps/plugin-opener";
import { openDoc, type OpenDoc, type SaveStatus } from "./lib/crdt";
import { Editor, type OutlineItem } from "./components/Editor";
import { SlidersHorizontal, Upload } from "lucide-react";
import { StoryboardGrid } from "./components/storyboard/StoryboardGrid";

type View = "write" | "board";

const SAVE_STATUS_LABEL: Record<SaveStatus, string> = {
  saved: "Saved",
  unsaved: "Unsaved changes",
  saving: "Saving…",
  error: "Save failed",
};

// Stage 2 slice 2a: editor appearance settings (persisted locally).
interface EditorSettings {
  width: string; // "46" | "66" | "84" | "full" (ch units unless "full")
  fontSize: string; // px
  lineHeight: string; // unitless multiplier
}
const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  width: "66",
  fontSize: "18",
  lineHeight: "1.625",
};
const EDITOR_SETTINGS_KEY = "storiesby.nj.editorSettings";

/**
 * Director's Viewfinder — Stage 0 reliability + Stage 1 projects/documents.
 *
 * Load-bearing pieces:
 *   1. Lenis mounts once and tears down cleanly (StrictMode-safe)
 *   2. Focus mode dims chrome only while actively typing
 *   3. CRDT documents open from SQLite and persist through kills (S1 gate);
 *      switching documents/projects always destroys (flushes) the old doc
 *      before opening the next one
 *   4. Save status is visible and failures are retryable (TTD §3.1)
 *   5. Window close flushes pending writes before allowing close
 */
function App() {
  useLenis();
  const [focus, setFocus] = useState(false);
  const [view, setView] = useState<View>("write");
  const [stats, setStats] = useState({ words: 0, chars: 0 });
  const [editorSettings, setEditorSettings] = useState<EditorSettings>(() => {
    try {
      const raw = localStorage.getItem(EDITOR_SETTINGS_KEY);
      if (raw) {
        return {
          ...DEFAULT_EDITOR_SETTINGS,
          ...(JSON.parse(raw) as Partial<EditorSettings>),
        };
      }
    } catch {
      /* first run or storage unavailable */
    }
    return DEFAULT_EDITOR_SETTINGS;
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [outlineItems, setOutlineItems] = useState<OutlineItem[]>([]);
  const jumpRef = useRef<((pos: number) => void) | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(EDITOR_SETTINGS_KEY, JSON.stringify(editorSettings));
    } catch {
      /* storage unavailable — settings just won't persist */
    }
  }, [editorSettings]);

  const handleOutline = useCallback(
    (items: OutlineItem[]) => setOutlineItems(items),
    [],
  );
  const handleRegisterJump = useCallback(
    (fn: ((pos: number) => void) | null) => {
      jumpRef.current = fn;
    },
    [],
  );
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [doc, setDoc] = useState<OpenDoc | null>(null);
  const docRef = useRef<OpenDoc | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [restoreName, setRestoreName] = useState<string | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);

  // ── Stage 1: projects & documents ──────────────────────────────────────
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [projectQuery, setProjectQuery] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [renamingProject, setRenamingProject] = useState(false);
  const [projectNameDraft, setProjectNameDraft] = useState("");
  const [confirmDeleteProject, setConfirmDeleteProject] = useState(false);
  const [newDocTitle, setNewDocTitle] = useState("");
  const [newDocType, setNewDocType] = useState<DocumentType>("prose");
  const [renamingDocId, setRenamingDocId] = useState<string | null>(null);
  const [docTitleDraft, setDocTitleDraft] = useState("");
  const [confirmDeleteDocId, setConfirmDeleteDocId] =
    useState<string | null>(null);
  const [manageBusy, setManageBusy] = useState(false);
  // Stage 1 slice 2: trash, folders, description, content search
  const [deletedDocuments, setDeletedDocuments] = useState<DocumentInfo[]>([]);
  const [deletedProjects, setDeletedProjects] = useState<ProjectInfo[]>([]);
  const [showProjectTrash, setShowProjectTrash] = useState(false);
  const [confirmPermDeleteProjectId, setConfirmPermDeleteProjectId] =
    useState<string | null>(null);
  const [confirmPermDeleteDocId, setConfirmPermDeleteDocId] =
    useState<string | null>(null);
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [newDocFolder, setNewDocFolder] = useState("");
  const [docSearchQuery, setDocSearchQuery] = useState("");
  const [docSearchResults, setDocSearchResults] = useState<
    DocumentInfo[] | null
  >(null);
  const [docSearching, setDocSearching] = useState(false);
  // Stage 2 slice 2b: import/export
  const [pendingImport, setPendingImport] = useState<{
    docId: string;
    html: string;
  } | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const currentProject = projects.find((p) => p.id === projectId) ?? null;
  const currentDocument = documents.find((d) => d.id === docId) ?? null;
  const activeDocs = documents.filter((d) => !d.archivedAt);
  const archivedDocs = documents.filter((d) => d.archivedAt);
  const filteredProjects = projects.filter((p) =>
    p.name.toLowerCase().includes(projectQuery.trim().toLowerCase()),
  );
  const allFolders = [
    ...new Set(documents.map((d) => d.folder).filter((f) => f !== "")),
  ];
  // Active documents grouped by folder, first-appearance order.
  const folderGroups: { folder: string; docs: DocumentInfo[] }[] = [];
  for (const d of activeDocs) {
    const group = folderGroups.find((g) => g.folder === d.folder);
    if (group) group.docs.push(d);
    else folderGroups.push({ folder: d.folder, docs: [d] });
  }

  // Status callbacks arrive from Yjs update events / flush timers, which can
  // fire while Editor syncs during a render pass (the session-(b) bug).
  // Deferring to a microtask keeps setState out of the render phase.
  const handleSaveStatus = useCallback(
    (next: SaveStatus, error?: string) => {
      queueMicrotask(() => {
        setSaveStatus(next);
        setSaveError(next === "error" ? error ?? "Unknown error" : null);
      });
    },
    [],
  );

  const handleRetrySave = useCallback(() => {
    void docRef.current?.flush().catch((e) => {
      console.error("[app] manual save retry failed:", e);
    });
  }, []);

  const refreshBackups = useCallback(async () => {
    if (!isTauri()) return;
    try {
      setBackups(await listBackups());
    } catch (e) {
      console.error("[app] listing backups failed:", e);
    }
  }, []);

  // Manual whole-database backup (TTD §3.3).
  const handleBackup = useCallback(async () => {
    if (!isTauri()) {
      setBackupMsg("Backups only work inside the desktop app, not a browser.");
      return;
    }
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const backup = await createBackup();
      await pruneBackups();
      setBackupMsg(`Backup created: ${backup.name}`);
      await refreshBackups();
    } catch (e) {
      console.error("[app] backup failed:", e);
      setBackupMsg(`Backup failed: ${String(e)}`);
    } finally {
      setBackupBusy(false);
    }
  }, [refreshBackups]);

  // Restore: safety-backup the current database first, then stage the
  // chosen backup (Rust swaps it in on next launch, clearing wal/shm).
  const handleRestore = useCallback(
    async (name: string) => {
      setRestoreBusy(true);
      setBackupMsg(null);
      try {
        const safety = await createBackup();
        await stageRestore(name);
        setBackupMsg(
          `Restore ready (${name}). Safety backup: ${safety.name}. ` +
            "Close the app and reopen it to finish.",
        );
        setRestoreName(null);
        await refreshBackups();
      } catch (e) {
        console.error("[app] restore staging failed:", e);
        setBackupMsg(`Restore failed: ${String(e)}`);
      } finally {
        setRestoreBusy(false);
      }
    },
    [refreshBackups],
  );

  // On launch: refresh the backup list, and take an automatic backup if
  // the newest one is older than the interval (no-op otherwise).
  useEffect(() => {
    if (!isTauri()) return;
    void refreshBackups();
    void ensureAutoBackup()
      .then(async (created) => {
        if (created) {
          setBackupMsg(`Automatic backup created: ${created.name}`);
          await refreshBackups();
        }
      })
      .catch((e) => {
        console.error("[app] automatic backup failed:", e);
        setBackupMsg(`Automatic backup failed: ${String(e)}`);
      });
  }, [refreshBackups]);

  // ── Document/project lifecycle ─────────────────────────────────────────

  const closeCurrentDoc = useCallback(async () => {
    const current = docRef.current;
    docRef.current = null;
    setDoc(null);
    setDocId(null);
    setStats({ words: 0, chars: 0 });
    setOutlineItems([]);
    if (current) {
      await current.destroy().catch((e) => {
        console.error("[app] closing document failed:", e);
      });
    }
  }, []);

  const openDocumentById = useCallback(
    async (id: string) => {
      await closeCurrentDoc();
      const opened = await openDoc(id, { onSaveStatus: handleSaveStatus });
      docRef.current = opened;
      setDocId(id);
      setDoc(opened);
    },
    [closeCurrentDoc, handleSaveStatus],
  );

  /** Reloads a project's documents and opens its first active one (if any),
   *  assuming no document is currently open. Returns the document list. */
  const loadDocsAndOpenFirst = useCallback(
    async (pid: string): Promise<DocumentInfo[]> => {
      const docs = await listDocuments(pid);
      setDocuments(docs);
      setDeletedDocuments(await listDeletedDocuments(pid));
      const first = docs.find((d) => !d.archivedAt);
      if (first) {
        const opened = await openDoc(first.id, {
          onSaveStatus: handleSaveStatus,
        });
        docRef.current = opened;
        setDocId(first.id);
        setDoc(opened);
      }
      return docs;
    },
    [handleSaveStatus],
  );

  const switchProject = useCallback(
    async (pid: string) => {
      setManageBusy(true);
      try {
        await touchProject(pid).catch((e) => {
          console.error("[app] touching project failed:", e);
        });
        await closeCurrentDoc();
        setSceneId(await ensureSceneForProject(pid));
        setProjectId(pid);
        setConfirmDeleteProject(false);
        setRenamingProject(false);
        setRenamingDocId(null);
        setConfirmDeleteDocId(null);
        setDocSearchResults(null);
        setDocSearchQuery("");
        setEditingDescription(false);
        await loadDocsAndOpenFirst(pid);
        setProjects(await listProjects());
      } catch (e) {
        console.error("[app] switch project failed:", e);
        setOpenError(String(e));
      } finally {
        setManageBusy(false);
      }
    },
    [closeCurrentDoc, loadDocsAndOpenFirst],
  );

  /** After the current project was archived/trashed: switch to the first
   *  remaining project, or create a fresh Untitled Project (the app always
   *  has exactly the seeded fallback of one project). */
  const switchAwayFromRemovedProject = useCallback(async () => {
    const remaining = await listProjects();
    setProjects(remaining);
    if (remaining.length > 0) {
      await switchProject(remaining[0].id);
    } else {
      const freshId = await createProject("Untitled Project");
      await switchProject(freshId);
    }
  }, [switchProject]);

  const refreshDocuments = useCallback(async (pid: string | null) => {
    if (!pid) return;
    const [docs, deleted] = await Promise.all([
      listDocuments(pid),
      listDeletedDocuments(pid),
    ]);
    setDocuments(docs);
    setDeletedDocuments(deleted);
  }, []);

  const handleCreateProject = useCallback(async () => {
    const name = newProjectName.trim() || "Untitled Project";
    setCreatingProject(false);
    setNewProjectName("");
    const id = await createProject(name).catch((e) => {
      console.error("[app] create project failed:", e);
      return null;
    });
    if (id) await switchProject(id);
  }, [newProjectName, switchProject]);

  const handleRenameProject = useCallback(async () => {
    if (!projectId) return;
    const name = projectNameDraft.trim();
    if (name) {
      await renameProject(projectId, name).catch((e) => {
        console.error("[app] rename project failed:", e);
      });
    }
    setRenamingProject(false);
    setProjects(await listProjects());
  }, [projectId, projectNameDraft]);

  const handleArchiveProject = useCallback(async () => {
    if (!projectId) return;
    setManageBusy(true);
    try {
      await setProjectArchived(projectId, true);
      await switchAwayFromRemovedProject();
    } catch (e) {
      console.error("[app] archive project failed:", e);
      setOpenError(String(e));
    } finally {
      setManageBusy(false);
    }
  }, [projectId, switchAwayFromRemovedProject]);

  const handleDeleteProject = useCallback(async () => {
    if (!projectId) return;
    setManageBusy(true);
    try {
      await trashProject(projectId);
      setConfirmDeleteProject(false);
      await switchAwayFromRemovedProject();
    } catch (e) {
      console.error("[app] delete project failed:", e);
      setOpenError(String(e));
    } finally {
      setManageBusy(false);
    }
  }, [projectId, switchAwayFromRemovedProject]);

  // Stage 2 slice 2b: export current document as Markdown (toolbar button
  // converts the editor content; here we only persist it), and import a
  // .md/.txt file as a brand-new document.
  const handleExportMarkdown = useCallback(
    async (markdown: string) => {
      if (!isTauri()) {
        setExportMsg("Export only works inside the desktop app, not a browser.");
        return;
      }
      const fileName = `${safeFileName(currentDocument?.title ?? "document")}.md`;
      try {
        const path = await writeExportFile(fileName, markdown);
        setLastExportPath(path);
        setExportMsg(`Exported: ${fileName}`);
      } catch (e) {
        console.error("[app] export failed:", e);
        setExportMsg(`Export failed: ${String(e)}`);
      }
    },
    [currentDocument],
  );

  const handleOpenExportsFolder = useCallback(async () => {
    if (!isTauri()) return;
    try {
      await openPath(await exportsDir());
    } catch (e) {
      console.error("[app] opening exports folder failed:", e);
      setExportMsg(`Could not open folder: ${String(e)}`);
    }
  }, []);

  const handleImported = useCallback(() => setPendingImport(null), []);

  const handleImportFile = useCallback(
    async (file: File) => {
      if (!projectId) return;
      try {
        const text = await file.text();
        const isMd = /\.(md|markdown)$/i.test(file.name);
        const html = isMd ? markdownToHtml(text) : textToHtml(text);
        const title =
          file.name.replace(/\.(md|markdown|txt)$/i, "").trim() || "Imported";
        const id = await createDocument(projectId, title, "prose", "");
        setPendingImport({ docId: id, html });
        setExportMsg(`Imported: ${file.name}`);
        setLastExportPath(null);
        await refreshDocuments(projectId);
        await openDocumentById(id);
      } catch (e) {
        console.error("[app] import failed:", e);
        setExportMsg(`Import failed: ${String(e)}`);
      }
    },
    [projectId, refreshDocuments, openDocumentById],
  );

  const handleCreateDocument = useCallback(async () => {
    if (!projectId) return;
    const title = newDocTitle.trim() || "Untitled";
    setManageBusy(true);
    try {
      const id = await createDocument(
        projectId,
        title,
        newDocType,
        newDocFolder,
      );
      setNewDocTitle("");
      setNewDocFolder("");
      setDocSearchResults(null);
      await refreshDocuments(projectId);
      await openDocumentById(id);
    } catch (e) {
      console.error("[app] create document failed:", e);
      setOpenError(String(e));
    } finally {
      setManageBusy(false);
    }
  }, [
    projectId,
    newDocTitle,
    newDocType,
    newDocFolder,
    refreshDocuments,
    openDocumentById,
  ]);

  const handleOpenDocument = useCallback(
    async (id: string) => {
      if (id === docId) return;
      setManageBusy(true);
      try {
        await openDocumentById(id);
      } catch (e) {
        console.error("[app] open document failed:", e);
        setOpenError(String(e));
      } finally {
        setManageBusy(false);
      }
    },
    [docId, openDocumentById],
  );

  const handleRenameDocument = useCallback(
    async (id: string) => {
      const title = docTitleDraft.trim();
      if (title) {
        await renameDocument(id, title).catch((e) => {
          console.error("[app] rename document failed:", e);
        });
      }
      setRenamingDocId(null);
      await refreshDocuments(projectId);
    },
    [docTitleDraft, projectId, refreshDocuments],
  );

  const handleDuplicateDocument = useCallback(
    async (id: string) => {
      setManageBusy(true);
      try {
        await duplicateDocument(id);
        await refreshDocuments(projectId);
      } catch (e) {
        console.error("[app] duplicate document failed:", e);
        setOpenError(String(e));
      } finally {
        setManageBusy(false);
      }
    },
    [projectId, refreshDocuments],
  );

  const handleMoveDocument = useCallback(
    async (id: string, direction: "up" | "down") => {
      await moveDocument(id, direction).catch((e) => {
        console.error("[app] move document failed:", e);
      });
      await refreshDocuments(projectId);
    },
    [projectId, refreshDocuments],
  );

  /** After the open document was archived/trashed: close it and open the
   *  project's first remaining active document (if any). */
  const replaceCurrentDocument = useCallback(async () => {
    if (!projectId) return;
    await closeCurrentDoc();
    await loadDocsAndOpenFirst(projectId);
  }, [projectId, closeCurrentDoc, loadDocsAndOpenFirst]);

  const handleArchiveDocument = useCallback(
    async (doc: DocumentInfo) => {
      setManageBusy(true);
      try {
        await setDocumentArchived(doc.id, true);
        if (doc.id === docId) await replaceCurrentDocument();
        else await refreshDocuments(projectId);
      } catch (e) {
        console.error("[app] archive document failed:", e);
        setOpenError(String(e));
      } finally {
        setManageBusy(false);
      }
    },
    [docId, projectId, refreshDocuments, replaceCurrentDocument],
  );

  const handleRestoreDocument = useCallback(
    async (id: string) => {
      await setDocumentArchived(id, false).catch((e) => {
        console.error("[app] restore document failed:", e);
      });
      await refreshDocuments(projectId);
    },
    [projectId, refreshDocuments],
  );

  const handleDeleteDocument = useCallback(
    async (id: string) => {
      setManageBusy(true);
      try {
        await trashDocument(id);
        setConfirmDeleteDocId(null);
        if (id === docId) await replaceCurrentDocument();
        else await refreshDocuments(projectId);
      } catch (e) {
        console.error("[app] delete document failed:", e);
        setOpenError(String(e));
      } finally {
        setManageBusy(false);
      }
    },
    [docId, projectId, refreshDocuments, replaceCurrentDocument],
  );

  // ── Stage 1 slice 2 handlers ───────────────────────────────────────────

  const refreshDeletedProjects = useCallback(async () => {
    try {
      setDeletedProjects(await listDeletedProjects());
    } catch (e) {
      console.error("[app] listing trashed projects failed:", e);
    }
  }, []);

  const handleDuplicateProject = useCallback(async () => {
    if (!projectId) return;
    setManageBusy(true);
    try {
      const copyId = await duplicateProject(projectId);
      await switchProject(copyId);
    } catch (e) {
      console.error("[app] duplicate project failed:", e);
      setOpenError(String(e));
    } finally {
      setManageBusy(false);
    }
  }, [projectId, switchProject]);

  const handleSaveDescription = useCallback(async () => {
    if (!projectId) return;
    await setProjectDescription(projectId, descriptionDraft.trim()).catch(
      (e) => {
        console.error("[app] save description failed:", e);
      },
    );
    setEditingDescription(false);
    setProjects(await listProjects());
  }, [projectId, descriptionDraft]);

  const handleRestoreDeletedProject = useCallback(
    async (id: string) => {
      await restoreProject(id).catch((e) => {
        console.error("[app] restore project failed:", e);
      });
      setProjects(await listProjects());
      await refreshDeletedProjects();
    },
    [refreshDeletedProjects],
  );

  const handlePermanentDeleteProject = useCallback(
    async (id: string) => {
      setManageBusy(true);
      try {
        await permanentDeleteProject(id);
        setConfirmPermDeleteProjectId(null);
        await refreshDeletedProjects();
      } catch (e) {
        console.error("[app] permanent project delete failed:", e);
        setOpenError(String(e));
      } finally {
        setManageBusy(false);
      }
    },
    [refreshDeletedProjects],
  );

  const handleRestoreDeletedDocument = useCallback(
    async (id: string) => {
      await restoreDocument(id).catch((e) => {
        console.error("[app] restore document failed:", e);
      });
      await refreshDocuments(projectId);
    },
    [projectId, refreshDocuments],
  );

  const handlePermanentDeleteDocument = useCallback(
    async (id: string) => {
      setManageBusy(true);
      try {
        await permanentDeleteDocument(id);
        setConfirmPermDeleteDocId(null);
        await refreshDocuments(projectId);
      } catch (e) {
        console.error("[app] permanent document delete failed:", e);
        setOpenError(String(e));
      } finally {
        setManageBusy(false);
      }
    },
    [projectId, refreshDocuments],
  );

  const handleSetDocumentFolder = useCallback(
    async (id: string, folder: string) => {
      await setDocumentFolder(id, folder).catch((e) => {
        console.error("[app] set document folder failed:", e);
      });
      await refreshDocuments(projectId);
    },
    [projectId, refreshDocuments],
  );

  const handleSearchDocuments = useCallback(async () => {
    if (!projectId) return;
    if (!docSearchQuery.trim()) {
      setDocSearchResults(null);
      return;
    }
    setDocSearching(true);
    try {
      setDocSearchResults(await searchDocuments(projectId, docSearchQuery));
    } catch (e) {
      console.error("[app] document search failed:", e);
      setOpenError(String(e));
    } finally {
      setDocSearching(false);
    }
  }, [projectId, docSearchQuery]);

  // Focus-mode breathing dims only while typing, undims after a short idle.
  const handleActivity = useCallback(() => {
    setTyping(true);
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(false), 2500);
  }, []);

  useEffect(() => {
    return () => {
      if (typingTimer.current) clearTimeout(typingTimer.current);
    };
  }, []);

  // Esc exits focus mode
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setFocus(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Flush pending writes before the window is allowed to close (TTD §3.1).
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        try {
          await docRef.current?.flush();
        } catch (e) {
          console.error("[app] flush on close failed:", e);
        }
        try {
          await getCurrentWindow().destroy();
        } catch (e) {
          // Never swallow this silently again (it hid the missing
          // core:window:allow-destroy permission).
          console.error("[app] closing window after flush failed:", e);
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch((e) => console.error("[app] close handler failed:", e));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Initial open — StrictMode-safe: cancel flag + destroy on cleanup.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Plain browser/preview has no Tauri bridge — say so plainly instead
        // of surfacing plugin-sql's "reading 'invoke'" TypeError.
        if (!isTauri()) {
          if (!cancelled) {
            setOpenError(
              "This page is running in a web browser, not the desktop app. " +
                "Close it, run `npm run tauri -- dev` in the project folder, and use the app window that opens.",
            );
          }
          return;
        }
        const seed = await ensureSeedDocument();
        if (cancelled) return;
        setProjects(await listProjects());
        if (cancelled) return;
        setProjectId(seed.projectId);
        setSceneId(seed.sceneId);
        setDocuments(await listDocuments(seed.projectId));
        setDeletedDocuments(await listDeletedDocuments(seed.projectId));
        setDeletedProjects(await listDeletedProjects());
        if (cancelled) return;
        const opened = await openDoc(seed.documentId, {
          onSaveStatus: handleSaveStatus,
        });
        if (cancelled) {
          await opened.destroy();
          return;
        }
        docRef.current = opened;
        setDocId(seed.documentId);
        setDoc(opened);
      } catch (e) {
        console.error("[app] failed to open document:", e);
        if (!cancelled) setOpenError(String(e));
      }
    })();
    return () => {
      cancelled = true;
      const current = docRef.current;
      docRef.current = null;
      void current?.destroy().catch((e) => {
        console.error("[app] document destroy failed:", e);
      });
      setDoc(null);
    };
  }, [handleSaveStatus]);

  // When typing, the UI breathes — chrome dims to 8% (only while typing).
  const breathing = focus && typing;

  const smallAction =
    "text-[10px] text-secondary transition-colors duration-200 hover:text-accent disabled:opacity-40";
  const inputCls =
    "min-w-0 flex-1 rounded border border-border bg-surface-highlight px-2 py-1.5 text-xs text-primary placeholder:text-secondary/60";

  return (
    <div className="flex h-full overflow-hidden bg-background text-primary">
      {/* ── Left rail: projects, views, documents, backups ─────────── */}
      <aside
        className="flex w-64 shrink-0 flex-col border-r border-border bg-surface transition-all duration-[600ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
        style={{
          marginLeft: focus ? "-16rem" : 0,
          opacity: focus ? 0 : 1,
        }}
        aria-hidden={focus}
      >
        <header className="border-b border-border px-5 py-4">
          <p className="text-[11px] tracking-[0.22em] text-secondary uppercase">
            Stories by Nj
          </p>
          {currentProject && (
            <p className="mt-1 truncate text-sm text-primary" title={currentProject.name}>
              {currentProject.name}
            </p>
          )}
          {currentProject?.description && (
            <p
              className="mt-0.5 truncate text-[11px] text-secondary"
              title={currentProject.description}
            >
              {currentProject.description}
            </p>
          )}
        </header>

        {/* Project switcher + actions */}
        <div className="space-y-2 border-b border-border p-3">
          <input
            value={projectQuery}
            onChange={(e) => setProjectQuery(e.target.value)}
            placeholder="Search projects"
            aria-label="Search projects"
            className={`${inputCls} w-full`}
          />
          <div className="flex gap-2">
            <select
              value={projectId ?? ""}
              onChange={(e) => {
                if (e.target.value) void switchProject(e.target.value);
              }}
              disabled={manageBusy || projects.length === 0}
              aria-label="Current project"
              className="min-w-0 flex-1 rounded border border-border bg-surface-highlight px-2 py-1.5 text-xs text-primary disabled:opacity-40"
            >
              {filteredProjects.length === 0 && (
                <option value="">No projects</option>
              )}
              {filteredProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              onClick={() => setCreatingProject((v) => !v)}
              disabled={manageBusy}
              title="New project"
              aria-label="New project"
              className="focus-ring shrink-0 rounded border border-border px-2.5 text-sm text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent disabled:opacity-40"
            >
              +
            </button>
          </div>

          {creatingProject && (
            <div className="flex gap-2">
              <input
                autoFocus
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCreateProject();
                  if (e.key === "Escape") setCreatingProject(false);
                }}
                placeholder="Project name"
                aria-label="New project name"
                className={inputCls}
              />
              <button
                onClick={() => void handleCreateProject()}
                className="focus-ring shrink-0 rounded border border-accent/50 px-2 py-1 font-mono text-[10px] text-accent transition-colors duration-200 hover:bg-accent/10"
              >
                Create
              </button>
              <button
                onClick={() => setCreatingProject(false)}
                className={`focus-ring shrink-0 px-1 ${smallAction}`}
              >
                Cancel
              </button>
            </div>
          )}

          {projectId && !renamingProject && (
            <div className="flex items-center gap-3">
              <button
                onClick={() => {
                  setProjectNameDraft(currentProject?.name ?? "");
                  setRenamingProject(true);
                  setConfirmDeleteProject(false);
                }}
                disabled={manageBusy}
                className={`focus-ring ${smallAction}`}
              >
                Rename
              </button>
              <button
                onClick={() => void handleDuplicateProject()}
                disabled={manageBusy}
                className={`focus-ring ${smallAction}`}
              >
                Duplicate
              </button>
              <button
                onClick={() => {
                  setDescriptionDraft(currentProject?.description ?? "");
                  setEditingDescription(true);
                }}
                disabled={manageBusy}
                className={`focus-ring ${smallAction}`}
              >
                Description
              </button>
              <button
                onClick={() => void handleArchiveProject()}
                disabled={manageBusy}
                className={`focus-ring ${smallAction}`}
              >
                Archive
              </button>
              {confirmDeleteProject ? (
                <>
                  <span className="text-[10px] text-danger">Delete?</span>
                  <button
                    onClick={() => void handleDeleteProject()}
                    disabled={manageBusy}
                    className="focus-ring text-[10px] text-danger disabled:opacity-40"
                  >
                    Confirm
                  </button>
                  <button
                    onClick={() => setConfirmDeleteProject(false)}
                    className={`focus-ring ${smallAction}`}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setConfirmDeleteProject(true)}
                  disabled={manageBusy}
                  className={`focus-ring ${smallAction}`}
                >
                  Delete
                </button>
              )}
            </div>
          )}

          {renamingProject && projectId && (
            <div className="flex gap-2">
              <input
                autoFocus
                value={projectNameDraft}
                onChange={(e) => setProjectNameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleRenameProject();
                  if (e.key === "Escape") setRenamingProject(false);
                }}
                aria-label="Project name"
                className={inputCls}
              />
              <button
                onClick={() => void handleRenameProject()}
                className="focus-ring shrink-0 rounded border border-accent/50 px-2 py-1 font-mono text-[10px] text-accent transition-colors duration-200 hover:bg-accent/10"
              >
                Save
              </button>
              <button
                onClick={() => setRenamingProject(false)}
                className={`focus-ring shrink-0 px-1 ${smallAction}`}
              >
                Cancel
              </button>
            </div>
          )}

          {editingDescription && projectId && (
            <div className="flex gap-2">
              <input
                autoFocus
                value={descriptionDraft}
                onChange={(e) => setDescriptionDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSaveDescription();
                  if (e.key === "Escape") setEditingDescription(false);
                }}
                placeholder="Project description"
                aria-label="Project description"
                className={inputCls}
              />
              <button
                onClick={() => void handleSaveDescription()}
                className="focus-ring shrink-0 rounded border border-accent/50 px-2 py-1 font-mono text-[10px] text-accent transition-colors duration-200 hover:bg-accent/10"
              >
                Save
              </button>
              <button
                onClick={() => setEditingDescription(false)}
                className={`focus-ring shrink-0 px-1 ${smallAction}`}
              >
                Cancel
              </button>
            </div>
          )}

          {deletedProjects.length > 0 && (
            <div>
              <button
                onClick={() => setShowProjectTrash((v) => !v)}
                className={`focus-ring ${smallAction}`}
              >
                Trash ({deletedProjects.length}) {showProjectTrash ? "▴" : "▾"}
              </button>
              {showProjectTrash && (
                <div className="mt-1 space-y-1">
                  {deletedProjects.map((p) => (
                    <div key={p.id} className="px-1">
                      {confirmPermDeleteProjectId === p.id ? (
                        <div className="flex items-center gap-2 py-0.5">
                          <span className="truncate text-[11px] text-danger">
                            Delete forever?
                          </span>
                          <button
                            onClick={() =>
                              void handlePermanentDeleteProject(p.id)
                            }
                            disabled={manageBusy}
                            className="focus-ring shrink-0 text-[10px] text-danger disabled:opacity-40"
                          >
                            Confirm
                          </button>
                          <button
                            onClick={() => setConfirmPermDeleteProjectId(null)}
                            className={`focus-ring shrink-0 ${smallAction}`}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 py-0.5">
                          <span className="truncate text-[11px] text-secondary/70">
                            {p.name}
                          </span>
                          <span className="flex shrink-0 items-center gap-2">
                            <button
                              onClick={() =>
                                void handleRestoreDeletedProject(p.id)
                              }
                              className={`focus-ring ${smallAction}`}
                            >
                              Restore
                            </button>
                            <button
                              onClick={() =>
                                setConfirmPermDeleteProjectId(p.id)
                              }
                              className={`focus-ring ${smallAction}`}
                            >
                              Delete forever
                            </button>
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <nav className="p-3 pb-0">
          {(
            [
              { id: "write", label: "Draft" },
              { id: "board", label: "Storyboard" },
            ] as const
          ).map((item, i) => {
            const active = item.id === view;
            return (
              <button
                key={item.id}
                onClick={() => setView(item.id)}
                aria-current={active ? "page" : undefined}
                className={`mb-1 w-full rounded px-3 py-2 text-left text-sm transition-colors duration-200 ${
                  active
                    ? "bg-surface-highlight text-primary"
                    : "text-secondary hover:bg-surface-highlight hover:text-primary"
                }`}
              >
                <span className="mr-2 font-mono text-[10px] text-secondary">
                  {String(i + 1).padStart(2, "0")}
                </span>
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Documents of the current project */}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" data-lenis-prevent>
          <p className="mt-2 mb-1 text-[10px] tracking-[0.18em] text-secondary uppercase">
            Documents
          </p>
          <div className="mb-2 flex gap-2">
            <input
              value={docSearchQuery}
              onChange={(e) => setDocSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSearchDocuments();
              }}
              placeholder="Search titles & text"
              aria-label="Search documents by title and content"
              className={inputCls}
            />
            <button
              onClick={() => void handleSearchDocuments()}
              disabled={docSearching || !projectId}
              className="focus-ring shrink-0 rounded border border-border px-2 py-1 font-mono text-[10px] text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent disabled:opacity-40"
            >
              {docSearching ? "…" : "Search"}
            </button>
          </div>

          {docSearchResults ? (
            <>
              <div className="mb-1 flex items-center justify-between px-1">
                <p className="text-[11px] text-secondary">
                  {docSearchResults.length} result
                  {docSearchResults.length === 1 ? "" : "s"} for “
                  {docSearchQuery.trim()}”
                </p>
                <button
                  onClick={() => {
                    setDocSearchResults(null);
                    setDocSearchQuery("");
                  }}
                  className={`focus-ring ${smallAction}`}
                >
                  Clear
                </button>
              </div>
              {docSearchResults.length === 0 && (
                <p className="px-1 py-1 text-xs text-secondary/70">
                  No matches.
                </p>
              )}
              {docSearchResults.map((d) => (
                <button
                  key={d.id}
                  onClick={() => void handleOpenDocument(d.id)}
                  disabled={manageBusy}
                  className={`mb-1 flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors duration-200 disabled:opacity-40 ${
                    d.id === docId
                      ? "bg-surface-highlight text-primary"
                      : "text-secondary hover:bg-surface-highlight hover:text-primary"
                  }`}
                >
                  <span className="truncate">{d.title}</span>
                  <span className="shrink-0 font-mono text-[9px] text-secondary/70 uppercase">
                    {d.folder || d.type}
                  </span>
                </button>
              ))}
            </>
          ) : (
            <>
              {activeDocs.length === 0 && (
                <p className="px-1 py-1 text-xs text-secondary/70">
                  No documents yet.
                </p>
              )}
              {folderGroups.map((group) => (
                <div key={group.folder || "__ungrouped"}>
                  {group.folder && (
                    <p className="mt-2 mb-1 px-2 font-mono text-[10px] tracking-[0.14em] text-accent/80 uppercase">
                      {group.folder}
                    </p>
                  )}
                  {group.docs.map((d) => {
            const isCurrent = d.id === docId;
            return (
              <div
                key={d.id}
                className={`mb-1 rounded ${
                  isCurrent ? "bg-surface-highlight" : ""
                }`}
              >
                {renamingDocId === d.id ? (
                  <div className="flex gap-2 p-1">
                    <input
                      autoFocus
                      value={docTitleDraft}
                      onChange={(e) => setDocTitleDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleRenameDocument(d.id);
                        if (e.key === "Escape") setRenamingDocId(null);
                      }}
                      aria-label="Document title"
                      className={inputCls}
                    />
                    <button
                      onClick={() => void handleRenameDocument(d.id)}
                      className="focus-ring shrink-0 rounded border border-accent/50 px-2 py-1 font-mono text-[10px] text-accent transition-colors duration-200 hover:bg-accent/10"
                    >
                      Save
                    </button>
                    <button
                      onClick={() => setRenamingDocId(null)}
                      className={`focus-ring shrink-0 px-1 ${smallAction}`}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => void handleOpenDocument(d.id)}
                    disabled={manageBusy}
                    aria-current={isCurrent ? "true" : undefined}
                    className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors duration-200 disabled:opacity-40 ${
                      isCurrent
                        ? "text-primary"
                        : "text-secondary hover:bg-surface-highlight hover:text-primary"
                    }`}
                  >
                    <span className="truncate">{d.title}</span>
                    <span className="shrink-0 font-mono text-[9px] text-secondary/70 uppercase">
                      {d.type}
                    </span>
                  </button>
                )}
                {isCurrent && renamingDocId !== d.id && (
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-2 pb-1.5">
                    <button
                      onClick={() => {
                        setDocTitleDraft(d.title);
                        setRenamingDocId(d.id);
                      }}
                      disabled={manageBusy}
                      className={`focus-ring ${smallAction}`}
                    >
                      Rename
                    </button>
                    <button
                      onClick={() => void handleDuplicateDocument(d.id)}
                      disabled={manageBusy}
                      className={`focus-ring ${smallAction}`}
                    >
                      Duplicate
                    </button>
                    <select
                      value={d.folder}
                      onChange={(e) =>
                        void handleSetDocumentFolder(d.id, e.target.value)
                      }
                      disabled={manageBusy}
                      aria-label="Document folder"
                      title="Move to folder"
                      className="rounded border border-border bg-surface-highlight px-1 py-0.5 text-[10px] text-secondary disabled:opacity-40"
                    >
                      <option value="">No folder</option>
                      {allFolders.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => void handleMoveDocument(d.id, "up")}
                      disabled={manageBusy}
                      aria-label="Move document up"
                      className={`focus-ring ${smallAction}`}
                    >
                      ↑
                    </button>
                    <button
                      onClick={() => void handleMoveDocument(d.id, "down")}
                      disabled={manageBusy}
                      aria-label="Move document down"
                      className={`focus-ring ${smallAction}`}
                    >
                      ↓
                    </button>
                    <button
                      onClick={() => void handleArchiveDocument(d)}
                      disabled={manageBusy}
                      className={`focus-ring ${smallAction}`}
                    >
                      Archive
                    </button>
                    {confirmDeleteDocId === d.id ? (
                      <>
                        <span className="text-[10px] text-danger">Delete?</span>
                        <button
                          onClick={() => void handleDeleteDocument(d.id)}
                          disabled={manageBusy}
                          className="focus-ring text-[10px] text-danger disabled:opacity-40"
                        >
                          Confirm
                        </button>
                        <button
                          onClick={() => setConfirmDeleteDocId(null)}
                          className={`focus-ring ${smallAction}`}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => setConfirmDeleteDocId(d.id)}
                        disabled={manageBusy}
                        className={`focus-ring ${smallAction}`}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
                  })}
                </div>
              ))}
            </>
          )}

          {/* Create document */}
          <div className="mt-3 space-y-2 border-t border-border pt-3">
            <input
              value={newDocTitle}
              onChange={(e) => setNewDocTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreateDocument();
              }}
              placeholder="Document title"
              aria-label="New document title"
              className={`${inputCls} w-full`}
            />
            <input
              value={newDocFolder}
              onChange={(e) => setNewDocFolder(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreateDocument();
              }}
              placeholder="Folder (optional)"
              aria-label="New document folder"
              className={`${inputCls} w-full`}
            />
            <div className="flex gap-2">
              <select
                value={newDocType}
                onChange={(e) => setNewDocType(e.target.value as DocumentType)}
                aria-label="Document type"
                className="rounded border border-border bg-surface-highlight px-2 py-1.5 text-xs text-primary"
              >
                <option value="prose">Prose</option>
                <option value="screenplay">Screenplay</option>
                <option value="treatment">Treatment</option>
              </select>
              <button
                onClick={() => void handleCreateDocument()}
                disabled={!projectId || manageBusy}
                className="focus-ring flex-1 rounded border border-border px-3 py-1.5 text-xs text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent disabled:opacity-40"
              >
                New document
              </button>
            </div>
            <p className="text-[10px] leading-relaxed text-secondary/60">
              Screenplay and treatment use the writing editor for now; their
              dedicated formats arrive in Stage 4.
            </p>
          </div>

          {outlineItems.length > 0 && (
            <div className="mt-3 border-t border-border pt-3">
              <p className="mb-1 text-[10px] tracking-[0.18em] text-secondary uppercase">
                Outline
              </p>
              {outlineItems.map((h, i) => (
                <button
                  key={`${h.pos}-${i}`}
                  onClick={() => jumpRef.current?.(h.pos)}
                  title={h.text}
                  className={`focus-ring block w-full truncate rounded px-2 py-1 text-left text-xs text-secondary transition-colors duration-200 hover:bg-surface-highlight hover:text-primary ${
                    h.level === 2 ? "pl-4" : h.level >= 3 ? "pl-6" : ""
                  }`}
                >
                  {h.text}
                </button>
              ))}
            </div>
          )}

          {archivedDocs.length > 0 && (
            <div className="mt-3 border-t border-border pt-3">
              <p className="mb-1 text-[10px] tracking-[0.18em] text-secondary uppercase">
                Archived
              </p>
              {archivedDocs.map((d) => (
                <div
                  key={d.id}
                  className="flex items-center justify-between gap-2 px-2 py-1"
                >
                  <span className="truncate text-xs text-secondary/70 line-through">
                    {d.title}
                  </span>
                  <button
                    onClick={() => void handleRestoreDocument(d.id)}
                    className={`focus-ring shrink-0 ${smallAction}`}
                  >
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}

          {deletedDocuments.length > 0 && (
            <div className="mt-3 border-t border-border pt-3">
              <p className="mb-1 text-[10px] tracking-[0.18em] text-secondary uppercase">
                Trash
              </p>
              {deletedDocuments.map((d) => (
                <div key={d.id} className="px-2 py-1">
                  {confirmPermDeleteDocId === d.id ? (
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[11px] text-danger">
                        Delete forever?
                      </span>
                      <button
                        onClick={() =>
                          void handlePermanentDeleteDocument(d.id)
                        }
                        disabled={manageBusy}
                        className="focus-ring shrink-0 text-[10px] text-danger disabled:opacity-40"
                      >
                        Confirm
                      </button>
                      <button
                        onClick={() => setConfirmPermDeleteDocId(null)}
                        className={`focus-ring shrink-0 ${smallAction}`}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[11px] text-secondary/70">
                        {d.title}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <button
                          onClick={() =>
                            void handleRestoreDeletedDocument(d.id)
                          }
                          className={`focus-ring ${smallAction}`}
                        >
                          Restore
                        </button>
                        <button
                          onClick={() => setConfirmPermDeleteDocId(d.id)}
                          className={`focus-ring ${smallAction}`}
                        >
                          Delete forever
                        </button>
                      </span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-border p-3">
          <button
            onClick={() => void handleBackup()}
            disabled={backupBusy}
            className="focus-ring w-full rounded border border-border px-3 py-2 text-left text-xs text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent disabled:opacity-40"
          >
            {backupBusy ? "Backing up…" : "Back up database"}
          </button>
          {backupMsg && (
            <p
              role="status"
              className={`mt-2 font-mono text-[10px] leading-relaxed ${
                backupMsg.includes("failed")
                  ? "text-danger"
                  : "text-secondary"
              }`}
            >
              {backupMsg}
            </p>
          )}
          {exportMsg && (
            <div className="mt-2">
              <p
                role="status"
                className={`font-mono text-[10px] leading-relaxed ${
                  exportMsg.includes("failed") || exportMsg.includes("Could not")
                    ? "text-danger"
                    : "text-secondary"
                }`}
              >
                {exportMsg}
              </p>
              {lastExportPath && (
                <button
                  onClick={() => void handleOpenExportsFolder()}
                  className={`focus-ring mt-1 ${smallAction}`}
                >
                  Open exports folder
                </button>
              )}
            </div>
          )}
          {backups.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-[10px] tracking-[0.18em] text-secondary uppercase">
                Backups
              </p>
              <div className="max-h-40 space-y-1 overflow-y-auto" data-lenis-prevent>
                {backups.map((backup) =>
                  restoreName === backup.name ? (
                    <div
                      key={backup.name}
                      className="rounded border border-accent/40 bg-surface-highlight/60 p-2"
                    >
                      <p className="text-[11px] text-primary">
                        Restore this backup? The app will need a restart to
                        finish. A safety backup of the current database is
                        made first.
                      </p>
                      <div className="mt-2 flex gap-2">
                        <button
                          onClick={() => void handleRestore(backup.name)}
                          disabled={restoreBusy}
                          className="focus-ring rounded border border-accent/50 px-2 py-1 font-mono text-[10px] text-accent transition-colors duration-200 hover:bg-accent/10 disabled:opacity-40"
                        >
                          {restoreBusy ? "Staging…" : "Confirm restore"}
                        </button>
                        <button
                          onClick={() => setRestoreName(null)}
                          disabled={restoreBusy}
                          className="focus-ring rounded border border-border px-2 py-1 font-mono text-[10px] text-secondary transition-colors duration-200 hover:text-primary disabled:opacity-40"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      key={backup.name}
                      className="flex items-center justify-between gap-2 rounded px-1 py-0.5"
                    >
                      <span
                        className="truncate font-mono text-[10px] text-secondary"
                        title={backup.name}
                      >
                        {backup.name}
                      </span>
                      <button
                        onClick={() => setRestoreName(backup.name)}
                        disabled={restoreBusy}
                        className="focus-ring shrink-0 rounded border border-border px-2 py-0.5 font-mono text-[10px] text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent disabled:opacity-40"
                      >
                        Restore
                      </button>
                    </div>
                  ),
                )}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* ── Center: writing surface ──────────────────────────────────── */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header
          className="flex items-center justify-between border-b border-border px-6 py-3 transition-opacity duration-[600ms]"
          style={{ opacity: breathing ? 0.08 : 1 }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                saveStatus === "error" ? "bg-danger" : "bg-accent"
              }`}
            />
            <span className="shrink-0 font-mono text-xs text-secondary">
              {focus ? "FOCUS" : "EDIT"}
            </span>
            {currentDocument && (
              <span className="truncate text-xs text-secondary" title={currentDocument.title}>
                {currentDocument.title}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            {/* Save state (TTD §3.1): visible, honest, retryable on failure. */}
            <span
              role="status"
              title={saveStatus === "error" && saveError ? saveError : undefined}
              className={`font-mono text-[11px] ${
                saveStatus === "error" ? "text-danger" : "text-secondary"
              }`}
            >
              {SAVE_STATUS_LABEL[saveStatus]}
            </span>
            {saveStatus === "error" && (
              <button
                onClick={handleRetrySave}
                className="focus-ring rounded border border-danger/50 px-3 py-1.5 text-xs text-danger transition-colors duration-200 hover:bg-danger/10"
              >
                Retry save
              </button>
            )}
            <button
              onClick={() => importInputRef.current?.click()}
              disabled={!projectId}
              title="Import a Markdown (.md) or text (.txt) file as a new document"
              className="focus-ring flex items-center gap-1.5 rounded border border-border px-3 py-1.5 text-xs text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" />
              Import
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleImportFile(f);
              }}
            />
            <div className="relative">
              <button
                onClick={() => setSettingsOpen((o) => !o)}
                aria-haspopup="true"
                aria-expanded={settingsOpen}
                title="Editor settings: width, text size, line spacing"
                className="focus-ring flex items-center gap-1.5 rounded border border-border px-3 py-1.5 text-xs text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Settings
              </button>
              {settingsOpen && (
                <>
                  <button
                    aria-hidden="true"
                    tabIndex={-1}
                    onClick={() => setSettingsOpen(false)}
                    className="fixed inset-0 z-20 cursor-default"
                  />
                  <div className="absolute top-full right-0 z-30 mt-2 w-60 rounded border border-border bg-surface p-3 shadow-xl">
                    <label className="mb-1 block text-[10px] tracking-[0.14em] text-secondary uppercase">
                      Page width
                    </label>
                    <select
                      value={editorSettings.width}
                      onChange={(e) =>
                        setEditorSettings((s) => ({ ...s, width: e.target.value }))
                      }
                      className={`${inputCls} mb-3 w-full`}
                      aria-label="Page width"
                    >
                      <option value="46">Compact</option>
                      <option value="66">Standard</option>
                      <option value="84">Wide</option>
                      <option value="full">Full width</option>
                    </select>
                    <label className="mb-1 block text-[10px] tracking-[0.14em] text-secondary uppercase">
                      Text size
                    </label>
                    <select
                      value={editorSettings.fontSize}
                      onChange={(e) =>
                        setEditorSettings((s) => ({ ...s, fontSize: e.target.value }))
                      }
                      className={`${inputCls} mb-3 w-full`}
                      aria-label="Text size"
                    >
                      <option value="16">Small</option>
                      <option value="18">Standard</option>
                      <option value="20">Large</option>
                      <option value="22">Extra large</option>
                    </select>
                    <label className="mb-1 block text-[10px] tracking-[0.14em] text-secondary uppercase">
                      Line spacing
                    </label>
                    <select
                      value={editorSettings.lineHeight}
                      onChange={(e) =>
                        setEditorSettings((s) => ({ ...s, lineHeight: e.target.value }))
                      }
                      className={`${inputCls} w-full`}
                      aria-label="Line spacing"
                    >
                      <option value="1.5">Compact</option>
                      <option value="1.625">Standard</option>
                      <option value="1.8">Relaxed</option>
                      <option value="2.1">Spacious</option>
                    </select>
                    <p className="mt-3 text-[10px] leading-relaxed text-secondary/70">
                      Saved automatically on this PC.
                    </p>
                  </div>
                </>
              )}
            </div>
            <button
              onClick={() => setFocus((f) => !f)}
              className="focus-ring rounded border border-border px-3 py-1.5 text-xs text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent"
            >
              {focus ? "Exit focus (Esc)" : "Enter focus"}
            </button>
          </div>
        </header>

        {view === "write" ? (
          /* Measure locks to ~66ch — the constraint that makes focus feel
             right. data-lenis-prevent: wheel events here scroll natively. */
          <div className="flex-1 overflow-y-auto" data-lenis-prevent>
            <div
            className="mx-auto my-16 w-full px-6"
            style={
              {
                maxWidth:
                  editorSettings.width === "full"
                    ? undefined
                    : `${editorSettings.width}ch`,
                "--editor-font-size": `${editorSettings.fontSize}px`,
                "--editor-line-height": editorSettings.lineHeight,
              } as CSSProperties
            }
          >
              {openError ? (
                <p className="font-mono text-sm text-danger">
                  Failed to open document: {openError}
                </p>
              ) : doc ? (
                <Editor
                  key={docId ?? "doc"}
                  ydoc={doc.ydoc}
                  onChange={(words, chars) => setStats({ words, chars })}
                  onActivity={handleActivity}
                  onOutline={handleOutline}
                  onRegisterJump={handleRegisterJump}
                  importHtml={
                    pendingImport?.docId === docId ? pendingImport.html : null
                  }
                  onImported={handleImported}
                  onExportMarkdown={(md) => void handleExportMarkdown(md)}
                />
              ) : projectId && documents.length === 0 ? (
                <p className="text-secondary">
                  No documents in this project yet — create one in the sidebar.
                </p>
              ) : (
                <p className="text-secondary">Opening document…</p>
              )}
            </div>
          </div>
        ) : sceneId ? (
          <StoryboardGrid sceneId={sceneId} />
        ) : (
          <p className="p-6 text-secondary">Opening sequence…</p>
        )}

        <footer
          className="flex items-center justify-between border-t border-border px-6 py-2 font-mono text-[11px] text-secondary transition-opacity duration-[600ms]"
          style={{ opacity: breathing ? 0.08 : 1 }}
        >
          <span>
            {stats.words} words · {stats.chars} chars
            {stats.words > 0
              ? ` · ${Math.max(1, Math.ceil(stats.words / 200))} min read`
              : ""}
          </span>
          <span
            className={saveStatus === "error" ? "text-danger" : undefined}
            title={saveStatus === "error" && saveError ? saveError : undefined}
          >
            {SAVE_STATUS_LABEL[saveStatus]}
            {saveStatus === "error" && saveError ? ` — ${saveError}` : ""}
          </span>
          <span>Offline · SQLite</span>
        </footer>
      </main>
    </div>
  );
}

export default App;
