import { useCallback, useSyncExternalStore } from 'react';
import type { LibraryView, OpenDocumentSnapshot, SessionTabState } from '../../../shared/api';
import { createElectronDocumentGateway } from './electron-document-gateway';
import { DocumentRuntime, type RestorePoint } from './runtime';
import { rekeyScroll } from './scroll-store';
import { useSettingsStore } from './settings';
import { useShell } from './shell';

const runtimes = new Map<string, DocumentRuntime>();
const documentGateway = createElectronDocumentGateway();
let registrySeq = 0;
const listeners = new Set<() => void>();

function bump(): void {
  registrySeq += 1;
  for (const listener of listeners) listener();
}

export function subscribeRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Draft materialization moved this runtime from `draft:<id>` to a package path.
 * The runtime instance, its canonical document, undo history, selection, and
 * the mounted editor are untouched; only identity maps and the shell tab move.
 */
function handlePackagePathChange(
  runtime: DocumentRuntime,
  previous: string,
  next: string,
  library?: LibraryView,
): void {
  if (runtimes.get(previous) === runtime) {
    runtimes.delete(previous);
    runtimes.set(next, runtime);
  }
  rekeyScroll(previous, next);
  const documentId = runtime.document.id;
  // Materialization can add a package inside a folder ("New note here"); the
  // scan returned by the same IPC call is the tree the user must see now.
  if (library !== undefined) useShell.getState().setLibrary(library);
  useShell.getState().rekeyDocument(previous, next, runtime.document.title);
  // Materialization does not change the document id: any per-document override
  // created while it was a draft follows the document to its package path.
  useSettingsStore.getState().adoptDocumentSettings(next, documentId);
  bump();
}

export function registerRuntime(
  snapshot: OpenDocumentSnapshot,
  tab: SessionTabState | undefined,
  collapsedTopics: readonly string[] | undefined,
): DocumentRuntime {
  const existing = runtimes.get(snapshot.packagePath);
  if (existing !== undefined) return existing;
  const collapsed = tab?.collapsed ?? collapsedTopics ?? [];
  const collapsedChapters = tab?.collapsedChapters ?? [];
  const restore: RestorePoint | null =
    tab === undefined
      ? null
      : { scrollTop: tab.scrollTop, selectedBlockId: tab.selectedBlockId };
  const runtime = new DocumentRuntime(snapshot, collapsed, restore, documentGateway);
  for (const id of collapsedChapters) runtime.collapsedChapters.add(id);
  runtime.onPackagePathChange = (previous, next, _documentId, library) => {
    handlePackagePathChange(runtime, previous, next, library);
  };
  runtimes.set(snapshot.packagePath, runtime);
  bump();
  void runtime.ensureChaptersHaveBlocks();
  return runtime;
}

export function getRuntime(packagePath: string | null | undefined): DocumentRuntime | null {
  if (packagePath === null || packagePath === undefined) return null;
  return runtimes.get(packagePath) ?? null;
}

/**
 * The open runtime for one canonical document id, or null when none is open or
 * two open packages share the id (a Finder duplicate). Callers must not guess
 * between ambiguous same-id copies.
 */
export function getRuntimeByDocumentId(
  documentId: string | null | undefined,
): DocumentRuntime | null {
  if (documentId === null || documentId === undefined || documentId.length === 0) return null;
  let found: DocumentRuntime | null = null;
  for (const runtime of runtimes.values()) {
    if (runtime.document.id !== documentId) continue;
    if (found !== null && found !== runtime) return null;
    found = runtime;
  }
  return found;
}

export function removeRuntime(packagePath: string): void {
  const runtime = runtimes.get(packagePath);
  if (runtime === undefined) return;
  runtime.dispose();
  runtimes.delete(packagePath);
  bump();
}

export function allRuntimes(): DocumentRuntime[] {
  return [...runtimes.values()];
}

export function registryVersion(): number {
  return registrySeq;
}

export function useRegistry(): number {
  const subscribe = useCallback((listener: () => void) => subscribeRegistry(listener), []);
  return useSyncExternalStore(subscribe, registryVersion, () => 0);
}

/** The runtime surface the subscription helper needs; `DocumentRuntime` fits. */
export interface SubscribableRuntime {
  subscribe(listener: () => void): () => void;
}

/**
 * Keep exactly one live subscription per current runtime.
 *
 * A node view can mount before its runtime is registered, and a draft moves to
 * a package path later; subscribing once at mount misses both. This helper
 * re-syncs against the live runtime list on every registry bump and unbinds a
 * replaced runtime by identity, not by path.
 */
export class RuntimeSubscriptionSet {
  private readonly listener: () => void;

  private readonly subscriptions = new Map<SubscribableRuntime, () => void>();

  constructor(listener: () => void) {
    this.listener = listener;
  }

  sync(runtimes: readonly SubscribableRuntime[]): void {
    const wanted = new Set(runtimes);
    for (const [runtime, unsubscribe] of this.subscriptions) {
      if (wanted.has(runtime)) continue;
      unsubscribe();
      this.subscriptions.delete(runtime);
    }
    for (const runtime of runtimes) {
      if (this.subscriptions.has(runtime)) continue;
      this.subscriptions.set(runtime, runtime.subscribe(this.listener));
    }
  }

  /** Active subscription count, for the unit test and diagnostics. */
  get size(): number {
    return this.subscriptions.size;
  }

  dispose(): void {
    for (const unsubscribe of this.subscriptions.values()) unsubscribe();
    this.subscriptions.clear();
  }
}

/**
 * Snapshot tag for `useRuntime`.
 *
 * A missing runtime returns a negative registry generation, so "no runtime yet"
 * can never equal a real `seq` (a fresh runtime starts at 0). A runtime's
 * identity is folded into the value: reopening a note at the same package path
 * creates a new runtime whose `seq` may match the old one, and the snapshot
 * still has to change.
 */
const runtimeIdentities = new WeakMap<SubscribableRuntime, number>();
let runtimeIdentitySeq = 0;

function runtimeIdentity(runtime: SubscribableRuntime): number {
  const known = runtimeIdentities.get(runtime);
  if (known !== undefined) return known;
  runtimeIdentitySeq += 1;
  runtimeIdentities.set(runtime, runtimeIdentitySeq);
  return runtimeIdentitySeq;
}

/** The tagged snapshot value; exported so the collision rule is unit-tested. */
export function runtimeSnapshotTagFor(
  runtime: (SubscribableRuntime & { seq: number }) | null,
  registryGeneration: number,
): number {
  if (runtime === null) return -registryGeneration - 1;
  return runtimeIdentity(runtime) * 1_000_000 + runtime.seq;
}

export function runtimeSnapshotTag(
  packagePath: string | null | undefined,
): number {
  return runtimeSnapshotTagFor(getRuntime(packagePath), registrySeq);
}

export function useRuntime(packagePath: string | null | undefined): {
  runtime: DocumentRuntime | null;
  seq: number;
} {
  const subscribe = useCallback(
    (listener: () => void) => {
      const subscriptions = new RuntimeSubscriptionSet(listener);
      const sync = (): void => {
        const runtime = getRuntime(packagePath);
        subscriptions.sync(runtime === null ? [] : [runtime]);
      };
      // The registry can gain the runtime later (mount order) or swap the
      // instance at the same path (close + reopen); rebind on every bump.
      const unsubscribeRegistry = subscribeRegistry(() => {
        sync();
        listener();
      });
      sync();
      return () => {
        unsubscribeRegistry();
        subscriptions.dispose();
      };
    },
    [packagePath],
  );
  const seq = useSyncExternalStore(
    subscribe,
    () => runtimeSnapshotTag(packagePath),
    () => 0,
  );
  return { runtime: getRuntime(packagePath), seq };
}

export function useAllDirty(): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const subscriptions = new RuntimeSubscriptionSet(listener);
    const sync = (): void => subscriptions.sync(allRuntimes());
    const unsubscribeRegistry = subscribeRegistry(() => {
      sync();
      listener();
    });
    sync();
    return () => {
      unsubscribeRegistry();
      subscriptions.dispose();
    };
  }, []);
  useSyncExternalStore(
    subscribe,
    () => allRuntimes().some((runtime) => runtime.dirty),
    () => false,
  );
  return allRuntimes().some((runtime) => runtime.dirty);
}
