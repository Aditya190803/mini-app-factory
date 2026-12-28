'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '@/convex/_generated/api';
import type { Doc } from '@/convex/_generated/dataModel';
import type { ProjectFile } from '@/lib/page-builder';
import { migrateProject } from '@/lib/migration';

type ProjectRecord = (Doc<'projects'> & { accessRole: 'owner' | 'editor' | 'viewer' }) | null | undefined;

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'conflict';

type ConfirmFn = (options: { title: string; description: string; confirmLabel?: string }) => Promise<boolean>;

/** One content edit keeps the fast path. Adds, deletes, and multi-file edits take the full save. */
function noteFileEdit(
  previous: ProjectFile[],
  next: ProjectFile[],
  dirtyPaths: Set<string>,
  fullSave: { current: boolean },
) {
  if (previous === next || fullSave.current) return;
  const previousByPath = new Map(previous.map((file) => [file.path, file]));
  if (previous.length !== next.length) {
    fullSave.current = true;
    dirtyPaths.clear();
    return;
  }
  let changed: string | null = null;
  const seen = new Set<string>();
  for (const file of next) {
    if (seen.has(file.path)) {
      fullSave.current = true;
      dirtyPaths.clear();
      return;
    }
    seen.add(file.path);
    const before = previousByPath.get(file.path);
    if (!before) {
      fullSave.current = true;
      dirtyPaths.clear();
      return;
    }
    if (before.content !== file.content || before.language !== file.language || before.fileType !== file.fileType) {
      if (changed) {
        fullSave.current = true;
        dirtyPaths.clear();
        return;
      }
      changed = file.path;
    }
  }
  if (seen.size !== previous.length || !changed) return;
  dirtyPaths.add(changed);
  if (dirtyPaths.size > 1) {
    fullSave.current = true;
    dirtyPaths.clear();
  }
}

function toProjectFiles(records: Array<{ path: string; content: string; language: string; fileType: string }>): ProjectFile[] {
  return records.map((file) => ({
    path: file.path,
    content: file.content,
    language: file.language as ProjectFile['language'],
    fileType: file.fileType as ProjectFile['fileType'],
  }));
}

/**
 * The editor's files and their persistence: first load, debounced autosave, explicit flush,
 * optimistic concurrency against `filesVersion`, and conflict recovery.
 */
export function useProjectFiles(params: {
  projectName: string;
  initialHTML: string;
  initialPrompt: string;
  projectData: ProjectRecord;
  signedIn: boolean;
  confirm: ConfirmFn;
  /** Called once with the first files, to seed undo history. */
  onLoaded: (files: ProjectFile[]) => void;
}) {
  const { projectName, initialHTML, initialPrompt, projectData, signedIn, confirm, onLoaded } = params;
  const [files, setFilesState] = useState<ProjectFile[]>([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [conflictKind, setConflictKind] = useState<'version' | 'error' | null>(null);

  /**
   * The filesVersion the in-memory `files` snapshot was built from.
   *
   * Sent with every save so a write built on stale state is rejected rather than applied —
   * saveFiles deletes any path missing from its input, so an overwrite is destructive, and now
   * that projects can have collaborators the other writer may be another person.
   *
   * Deliberately a ref, not derived from projectData: projectData.filesVersion is live and would
   * always match, which would make the check pass in exactly the case it exists to catch.
   */
  const filesVersionRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef<ProjectFile[] | null>(null);
  /** The files array last known to match the server. Autosave skips when nothing changed since. */
  const lastSavedRef = useRef<ProjectFile[] | null>(null);
  const filesRef = useRef<ProjectFile[]>([]);
  /** Paths whose content changed since the last successful save. One path uses `saveFile`. */
  const dirtyPathsRef = useRef(new Set<string>());
  /** Adds, deletes, or more than one dirty path. Those go through `saveFiles`. */
  const fullSaveRef = useRef(false);
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => {
    onLoadedRef.current = onLoaded;
  }, [onLoaded]);

  const saveProject = useMutation(api.projects.saveProject);
  const saveFilesAction = useMutation(api.files.saveFiles);
  const saveFileAction = useMutation(api.files.saveFile);
  const migrateLegacyFilesAction = useMutation(api.files.migrateLegacyFiles);

  const setFiles = useCallback((value: ProjectFile[] | ((current: ProjectFile[]) => ProjectFile[])) => {
    const previous = filesRef.current;
    const next = typeof value === 'function' ? value(previous) : value;
    filesRef.current = next;
    if (next === lastSavedRef.current) {
      dirtyPathsRef.current.clear();
      fullSaveRef.current = false;
    } else {
      noteFileEdit(previous, next, dirtyPathsRef.current, fullSaveRef);
    }
    setFilesState(next);
  }, []);
  const projectFiles = useQuery(api.files.getFilesByProject, projectData?._id ? { projectId: projectData._id } : 'skip');

  useEffect(() => {
    if (!projectFiles || hasLoaded) return;
    let loadedFiles: ProjectFile[] = [];
    if (projectFiles.length > 0) {
      loadedFiles = toProjectFiles(projectFiles);
      // Anchor optimistic concurrency to the version these files came from.
      filesVersionRef.current = projectData?.filesVersion ?? 0;
      lastSavedRef.current = loadedFiles;
    } else if (initialHTML) {
      loadedFiles = migrateProject(initialHTML);
      // Same reference as the state we are about to commit, so autosave does not write the
      // legacy blob through saveFiles while migrateLegacyFiles is still in flight.
      lastSavedRef.current = loadedFiles;

      // Hand the migration to Convex rather than writing it through saveFiles. An empty
      // projectFiles read is indistinguishable from one that has not propagated yet, and
      // saveFiles deletes any path missing from its input — so racing a just-finished
      // generation used to replace every generated page with the legacy blob's few files.
      // migrateLegacyFiles re-checks emptiness inside the transaction and only ever inserts.
      if (projectData?._id) {
        migrateLegacyFilesAction({ projectId: projectData._id, files: loadedFiles })
          .then((result) => {
            filesVersionRef.current = result.filesVersion;
            lastSavedRef.current = loadedFiles;
          })
          .catch((err) => console.error('Legacy migration failed', err));

        void saveProject({
          projectName,
          prompt: initialPrompt,
          status: 'completed',
          isPublished: projectData.isPublished,
          isMultiPage: false,
          pageCount: 1,
        }).catch(() => undefined);
      }
    }

    if (loadedFiles.length > 0) {
      setFiles(loadedFiles);
      onLoadedRef.current(loadedFiles);
      setHasLoaded(true);
    } else if (projectFiles.length === 0 && initialHTML === '') {
      setHasLoaded(true);
    }
  }, [projectFiles, initialHTML, projectData?._id, projectData?.isPublished, projectData?.filesVersion, hasLoaded, migrateLegacyFilesAction, saveProject, projectName, initialPrompt]);

  useEffect(() => {
    if (saveStatus !== 'saving' && saveStatus !== 'conflict') return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveStatus]);

  const canWrite = signedIn && Boolean(projectData?._id) && projectData?.accessRole !== 'viewer';

  const persistFiles = useCallback(async (
    nextFiles: ProjectFile[],
    opts?: { forceVersion?: number },
  ): Promise<boolean> => {
    if (!canWrite || !projectData?._id) return true;
    // Single-flight: a second writer (autosave racing a transform apply, two quick edits) queues
    // behind the in-flight save instead of racing it with the same expectedVersion — the loser
    // would always trip the version guard.
    if (savingRef.current) {
      pendingSaveRef.current = nextFiles;
      return true;
    }
    savingRef.current = true;
    setSaveStatus('saving');
    try {
      let current = nextFiles;
      let override = opts?.forceVersion;
      for (;;) {
        if (override === undefined && current === lastSavedRef.current) {
          dirtyPathsRef.current.clear();
          fullSaveRef.current = false;
          break;
        }
        const full = fullSaveRef.current || override !== undefined || dirtyPathsRef.current.size !== 1;
        const dirtyPath = dirtyPathsRef.current.size === 1 ? [...dirtyPathsRef.current][0] : undefined;
        const dirtyFile = !full && dirtyPath ? current.find((file) => file.path === dirtyPath) : undefined;
        fullSaveRef.current = false;
        dirtyPathsRef.current.clear();
        const expectedVersion = override ?? filesVersionRef.current ?? undefined;
        const result = dirtyFile
          ? await saveFileAction({
            projectId: projectData._id,
            path: dirtyFile.path,
            content: dirtyFile.content,
            language: dirtyFile.language,
            fileType: dirtyFile.fileType,
            expectedVersion,
          })
          : await saveFilesAction({
            projectId: projectData._id,
            files: current,
            expectedVersion,
          });
        filesVersionRef.current = result.filesVersion;
        lastSavedRef.current = current;
        override = undefined;
        const queued = pendingSaveRef.current;
        pendingSaveRef.current = null;
        if (!queued) break;
        current = queued;
      }
      setConflictKind(null);
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus((status) => (status === 'saved' ? 'idle' : status)), 2000);
      return true;
    } catch (err) {
      pendingSaveRef.current = null;
      const message = err instanceof Error ? err.message : '';
      // A version mismatch means another writer (transform apply, migration, second tab) landed
      // first. Park in conflict and let the user choose — retrying the same stale snapshot would
      // fail forever.
      console.error('Save failed', err);
      setConflictKind(message.includes('changed since they were loaded') ? 'version' : 'error');
      setSaveStatus('conflict');
      return false;
    } finally {
      savingRef.current = false;
    }
  }, [canWrite, projectData?._id, saveFileAction, saveFilesAction]);

  // Debounced autosave. Never retries while a save is in flight or parked in conflict: the parked
  // snapshot is stale by definition.
  useEffect(() => {
    if (!canWrite || !files.length) return;
    if (saveStatus === 'saving' || saveStatus === 'conflict') return;
    if (files === lastSavedRef.current) return;
    const timer = setTimeout(() => void persistFiles(files), 2000);
    return () => clearTimeout(timer);
  }, [files, canWrite, saveStatus, persistFiles]);

  /**
   * Save now instead of waiting for the autosave debounce. Builds and deploys read the stored
   * files, so anything typed in the last two seconds was otherwise left out of them.
   */
  const flushSave = useCallback(async () => {
    for (let waited = 0; savingRef.current && waited < 100; waited++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (filesRef.current === lastSavedRef.current || filesRef.current.length === 0) return;
    if (!(await persistFiles(filesRef.current))) {
      throw new Error('Your latest edits could not be saved. Resolve the save conflict first.');
    }
  }, [persistFiles]);

  /** Adopt files the server already saved (a transform, a restore) as the saved baseline. */
  const adoptSavedFiles = useCallback((savedFiles: ProjectFile[], filesVersion?: number) => {
    if (filesVersion === undefined) return;
    filesVersionRef.current = filesVersion;
    lastSavedRef.current = savedFiles;
    dirtyPathsRef.current.clear();
    fullSaveRef.current = false;
    pendingSaveRef.current = null;
    setConflictKind(null);
    setSaveStatus('idle');
  }, []);

  const getFilesVersion = useCallback(() => filesVersionRef.current ?? undefined, []);

  const reloadFromServer = useCallback(async () => {
    const ok = await confirm({
      title: 'Load latest version?',
      description: 'Someone else saved changes to this project. Loading the latest discards your unsaved edits.',
      confirmLabel: 'Load latest',
    });
    if (!ok || !projectFiles) return;
    const serverFiles = toProjectFiles(projectFiles);
    filesVersionRef.current = projectData?.filesVersion ?? filesVersionRef.current;
    lastSavedRef.current = serverFiles;
    setConflictKind(null);
    setSaveStatus('idle');
    setFiles(serverFiles);
  }, [confirm, projectFiles, projectData?.filesVersion]);

  const overwriteServer = useCallback(async () => {
    const ok = await confirm({
      title: 'Save your version anyway?',
      description: 'This replaces the latest saved files with what you see in the editor. Changes saved by others will be lost.',
      confirmLabel: 'Save anyway',
    });
    if (!ok) return;
    await persistFiles(filesRef.current, {
      forceVersion: projectData?.filesVersion ?? filesVersionRef.current ?? undefined,
    });
  }, [confirm, persistFiles, projectData?.filesVersion]);

  return {
    files,
    setFiles,
    filesRef,
    saveStatus,
    conflictKind,
    persistFiles,
    flushSave,
    adoptSavedFiles,
    getFilesVersion,
    reloadFromServer,
    overwriteServer,
  };
}
