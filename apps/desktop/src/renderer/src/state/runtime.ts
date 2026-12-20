/**
 * Per-document composition root.
 *
 * `DocumentRuntime` wires the collaborators for one open document and keeps
 * the UI-facing API:
 *
 * - `DocumentSession` owns the canonical document/revision, the serial queue,
 *   structural undo/redo, typed command application, and content-commit
 *   bookkeeping;
 * - `EditorProjection` owns the TipTap projection (build/extract/replace,
 *   reconcile, placement rebuild, M3h1 text-history replay);
 * - `SaveCoordinator` owns dirty state, autosave, retry/backoff, and flush;
 * - `DocumentGateway` is the only platform access (no `window.noteforest`
 *   here);
 * - this class owns the view/anchor/selection/health state and the fast DOM
 *   mutation paths.
 *
 * The TipTap document is the editing buffer; it is not stored in Zustand and
 * not mirrored per keystroke. Content is committed to the core store on a short
 * idle debounce; structural commands go through the typed command API
 * immediately and rebuild the editor document.
 */

import type { Editor } from '@tiptap/core';
import { notifyEditorCommitSync } from '../editor/bindings';
import type {
  AnchorBinding,
  AnchorIndex,
  AnchorRepairCommand,
  Asset,
  AssetAvailability,
  AssetAvailabilityIndex,
  AssetAvailabilityState,
  ContentNode,
  Document,
  DocumentCommand,
  JsonObject,
} from '@noteforest/core';
import {
  anchoredChildBranches,
  planBlockMerge,
  primaryParentBranch,
  removeAnchorBinding,
  textAnchorSelectorForBinding,
} from '@noteforest/core';
import { TextSelection } from '@tiptap/pm/state';
import type {
  ApplyResult,
  LibraryView,
  LockInfoView,
  MaterializeDraftResult,
  OpenDocumentSnapshot,
  RestoreBackupResult,
  SaveCopyResult,
  SaveFailureCode,
  SaveRequestOptions,
  SaveResult,
} from '../../../shared/api';
import { draftIdFromKey } from '../../../shared/drafts';
import { pmToContent, withBody, type PMNode } from '../lib/adapter';
import { blockContentFromEditorJson } from '../lib/page-edit';
import { buildExtractedChildDoc, deleteExtractedRange } from '../lib/extract-selection';
import { recordPerf } from '../lib/perf';
import {
  contentWithImage,
  contentWithImageAlt,
  contentWithImageAsset,
  contentWithImageCrop,
  contentWithImageScale,
  contentWithImageAlign,
  defaultImageAlt,
  imageNodeFor,
} from '../lib/image';
import type { BlockCaretLocation, BranchSelectionAnchor } from '../lib/anchor-selection';
import { blockCaretLocation, branchSelectionAnchor } from '../lib/anchor-selection';
import {
  setEditorSelectedAnchor,
  setEditorSelectedBlock,
  type EditorAnchorSelection,
} from '../editor/editor-ui';
import {
  blockAccentFromContent,
  contentWithBlockAccent,
  stripCanonicalAnchors,
  type BlockAccent,
} from '../lib/block-accent';
import {
  ancestorPath,
  blockTitle,
  chapterBlockIds,
  chapterIdOf,
  directChildIds,
  incomingBranch,
  parentIdOf,
  siblingIds,
} from '../lib/tree';
import { indentTarget, outdentTarget } from '../lib/indent';
import { reorderPairReason, reorderTarget } from '../lib/reorder';
import { pruneManualBreakIds, withManualBreakIds } from '../lib/manual-breaks';
import { pageOverrideFor, useSettingsStore } from './settings';
import type { DocumentGateway } from './document-gateway';
import { DocumentSession, type ContentChange } from './document-session';
import { createElectronDocumentGateway } from './electron-document-gateway';
import { EditorProjection, type RebuildOptions } from './editor-projection';
import { SaveCoordinator, type SaveFailure, type SaveState } from './save-coordinator';

export type { SaveState } from './save-coordinator';
export { withBlockLevel } from './editor-projection';

export interface RestorePoint {
  scrollTop: number;
  selectedBlockId: string | null;
}

export interface FocusBlockRequest {
  blockId: string;
  placement?: 'start' | 'end';
  select?: boolean;
  scroll?: boolean;
  seq: number;
}

function setFirstTextBlockLevel(
  content: ContentNode,
  level: 1 | 2 | 3 | null,
): ContentNode | null {
  const children = content.children ?? [];
  if (children.length === 0) return null;
  const first = children[0];
  if (first === undefined) return null;
  if (first.type !== 'paragraph' && first.type !== 'heading') return null;
  const nextFirst: ContentNode =
    level === null
      ? { ...first, type: 'paragraph' }
      : { ...first, type: 'heading', attrs: { ...first.attrs, level } };
  if (level === null) {
    delete (nextFirst as { attrs?: JsonObject }).attrs;
  }
  return {
    ...content,
    children: [nextFirst, ...children.slice(1)],
  };
}

export interface ApplyOutcome {
  ok: boolean;
  /** Short outcome, safe for a toast line. */
  message?: string;
  /** Technical line (an OS error or a path), shown only in Details. */
  details?: string;
  blockId?: string;
  chapterId?: string;
  anchorId?: string;
  branchId?: string;
  /** Content-addressed asset inserted by an image command. */
  assetId?: string;
  /** True when an existing edge was reused instead of creating a new one. */
  duplicate?: boolean;
  /**
   * Success-side information that is worth a toast (for example a reparent
   * that kept the old anchor as a reference). Never shown for a failed call.
   */
  notice?: string;
}

/**
 * A failed `ApplyResult` as an outcome: the platform already mapped a core
 * rejection to a short line and put the raw sentence in `details` (copy-plan
 * §E), so the outcome forwards both instead of dropping the technical line.
 */
function failedOutcome(
  result: { message?: string; details?: string },
  fallback: string,
): ApplyOutcome {
  return {
    ok: false,
    message: result.message ?? fallback,
    ...(result.details === undefined ? {} : { details: result.details }),
  };
}

export class DocumentRuntime {
  /**
   * Document key at call time: a real package path, or `draft:<id>` until the
   * first real mutation materializes the package. The document id never changes.
   */
  private currentPath: string;

  /**
   * Fires after a draft materializes, before the caller renders the new key.
   * The registry/actions use it to move the runtime and the shell tab from the
   * draft key to the package path without remounting the editor. The optional
   * library view is the post-materialization scan, so the sidebar tree shows
   * the new package (inside its target folder) immediately.
   */
  onPackagePathChange:
    | ((previous: string, next: string, documentId: string, library?: LibraryView) => void)
    | null = null;

  /** Last draft materialization failure (library missing, lock, disk). */
  draftError: { code: string; message: string } | null = null;

  private draftMaterializing: Promise<
    { ok: true } | { ok: false; code: string; message: string }
  > | null = null;

  status: OpenDocumentSnapshot['status'];

  readOnlyReason: string | undefined;

  /** Lock metadata for a read-only stale/live lock open. */
  lock: LockInfoView | undefined;

  /** Bumped for UI consumers after structural/selection/save-state changes. */
  seq = 0;

  /** Bumped only when the canonical structure changes. */
  version = 0;

  selectedBlockId: string | null = null;

  /** Anchor selected from a marker, quote chip, outline row, or block menu. */
  selectedAnchor: EditorAnchorSelection | null = null;
  /** Keep a just-selected anchor through the focus-driven editor sync. */
  private anchorFocusHold = false;
  /**
   * True only after a user action selected a block (canvas pointer/key, outline,
   * palette, marker). The mount-time editor selection is not user intent, so it
   * keeps the resting accent edges instead of muting the whole tree.
   */
  selectionExplicit = false;

  readonly collapsed = new Set<string>();
  /** View-only collapsed chapters in Continuous (never persisted in document.json or Page/PDF). */
  readonly collapsedChapters = new Set<string>();

  /**
   * Session image-asset availability. View-only: a missing file or SHA-256
   * mismatch marks the image and its anchors broken without changing canonical
   * content. Refreshed at open, reload, and when a command touches an asset.
   */
  private availability: Record<string, AssetAvailabilityState> = {};

  /** Visible recovery message when the editor had to be rebuilt from canonical. */
  repairNotice: string | null = null;

  /** Canonical document/revision, command queue, and structural history. */
  private readonly session: DocumentSession;

  /** TipTap projection: build/extract/replace/reconcile and text-history replay. */
  private readonly projection: EditorProjection;

  private readonly listeners = new Set<() => void>();
  private readonly editorListeners = new Set<() => void>();

  /** Save/autosave/flush lifecycle; the runtime wires it to the session queue. */
  private readonly saves: SaveCoordinator;

  /** Platform port. The default is the Electron composition-layer adapter. */
  private readonly gateway: DocumentGateway;

  private restorePoint: RestorePoint | null;

  private ensuredBlocks = false;

  /**
   * Direct primary children the Continuous renderer measured below their parent
   * (`useBelowStackPlacement`). View-only placement data: the block menu reads
   * it for the manual-break row-leader rule and nothing writes it to canonical.
   */
  belowChildIds: ReadonlySet<string> = new Set();

  /** Single-block active-editor mode (SAE) for large-note virtualization. */
  singleBlockMode = false;

  activeEditorBlockId: string | null = null;

  focusRequest: FocusBlockRequest | null = null;

  private focusSeq = 0;

  private anchorIndexOverride: AnchorIndex | null = null;

  private readonly pendingSingleBlockCommits = new Set<string>();

  constructor(
    snapshot: OpenDocumentSnapshot,
    collapsed: Iterable<string>,
    restore: RestorePoint | null,
    gateway: DocumentGateway = createElectronDocumentGateway(),
  ) {
    this.currentPath = snapshot.packagePath;
    this.status = snapshot.status;
    this.readOnlyReason = snapshot.readOnlyReason;
    this.lock = snapshot.lock;
    this.replaceAvailability(snapshot.assetAvailability);
    this.restorePoint = restore;
    this.gateway = gateway;
    this.session = new DocumentSession(snapshot.document, {
      packagePath: () => this.currentPath,
      gateway: this.gateway,
      adoptPackagePath: (next) => this.adoptPackagePath(next),
      isEditable: () => this.editable,
      commitEditor: () => this.commitContentInternal(),
      bumpVersion: () => {
        this.anchorIndexOverride = null;
        this.version += 1;
      },
      notify: () => this.notify(),
      markContentCommitted: () => this.saves.markContentCommitted(),
      noteStructuralChange: () => this.saves.noteStructuralChange(),
      recordFailure: (code, message, details) =>
        this.saves.recordFailure(code, message, details),
      saveError: () => this.saves.saveError,
      // The anchor index reads image availability through this port: a command
      // can flip an image anchor's state without changing block content.
      assetAvailability: () => this.availability,
    });
    this.projection = new EditorProjection({
      document: () => this.document,
      assetAvailability: () => this.assetAvailability,
      anchorIndex: () => this.anchorIndex,
      collapsed: () => this.collapsed,
      selectedBlockId: () => this.selectedBlockId,
      reveal: (blockId) => this.expandAncestors(blockId),
      setRepairNotice: (message) => {
        this.repairNotice = message;
      },
    });
    this.saves = new SaveCoordinator({
      queue: this.session.queue,
      isEditable: () => this.editable,
      commit: () => this.commitContentInternal(),
      write: (options) => this.writeDocument(options),
      saveCopy: () => this.gateway.saveCopy(this.packagePath),
      applyRevision: (revision) => this.session.applyRevision(revision),
      changed: () => this.notify(),
    });
    for (const id of collapsed) this.collapsed.add(id);
  }

  /** Document key: a package path, or `draft:<id>` before materialization. */
  get packagePath(): string {
    return this.currentPath;
  }

  /** The draft id while this document has no package, else null. */
  get draftId(): string | null {
    return draftIdFromKey(this.currentPath);
  }

  get isDraft(): boolean {
    return this.draftId !== null;
  }

  /**
   * Adopt the package path returned by materialization (or by a command/save
   * that materialized a draft). Content, revision, selection, and undo history
   * are untouched: only the document key changes. A materialize call passes the
   * fresh library scan so the sidebar tree updates without a manual Refresh.
   */
  adoptPackagePath(next: string, options?: { library?: LibraryView }): void {
    if (next.length === 0 || next === this.currentPath) return;
    const previous = this.currentPath;
    this.currentPath = next;
    this.draftError = null;
    this.onPackagePathChange?.(previous, next, this.document.id, options?.library);
    this.notify();
  }

  /**
   * Materialize a draft. Safe to call outside the serial queue and idempotent;
   * a non-draft returns ok immediately. The editor buffer is committed first,
   * so the first keystroke is included in the first package write.
   */
  ensureMaterialized(): Promise<
    { ok: true } | { ok: false; code: string; message: string; details?: string }
  > {
    if (!this.isDraft) return Promise.resolve({ ok: true });
    if (this.draftMaterializing !== null) return this.draftMaterializing;
    const run = this.session.queue.run(() => this.materializeLocked());
    this.draftMaterializing = run
      .then((result) => {
        // The package now exists with the canonical content. A failure the
        // coordinator recorded against the draft target (a live lock, a
        // missing library) is stale at that point and must not outlive the
        // package: the shell would show “not saved” for a written note.
        if (result.ok) this.saves.materializationSucceeded();
        return result;
      })
      .finally(() => {
        this.draftMaterializing = null;
      });
    return this.draftMaterializing;
  }

  /**
   * Materialization inside the serial queue (never `queue.run` from here). The
   * first content commit may already materialize through the lazy main-process
   * path; this re-checks the key before asking explicitly.
   */
  private async materializeLocked(): Promise<
    { ok: true } | { ok: false; code: string; message: string }
  > {
    if (!this.isDraft) return { ok: true };
    if (!this.editable) {
      return {
        ok: false,
        code: 'read-only',
        message: 'This note is open read-only. It can’t be saved.',
      };
    }
    this.saves.clearPendingCommit();
    const committed = await this.commitContentInternal();
    if (!committed) {
      const message = this.saveError ?? 'The pending edit wasn’t saved.';
      // The commit itself can fail because the lazy main-process materialization
      // failed (missing library, live lock); keep that visible on the draft too.
      this.draftError = {
        code: this.saves.saveFailure?.code ?? 'commit-failed',
        message,
      };
      this.notify();
      return { ok: false, code: 'save-failed', message };
    }
    if (!this.isDraft) return { ok: true };
    const documentKey = this.currentPath;
    let result: MaterializeDraftResult;
    try {
      result = await this.gateway.materializeDraft(documentKey);
    } catch (error) {
      result = {
        ok: false,
        code: 'unknown',
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (!result.ok) {
      this.draftError = { code: result.code, message: result.message };
      this.notify();
      return result;
    }
    this.adoptPackagePath(result.packagePath, { library: result.library });
    return { ok: true };
  }

  /** Save one document, materializing a dirty draft first. Runs inside the queue. */
  private async writeDocument(options?: SaveRequestOptions): Promise<SaveResult> {
    // An untouched draft is discarded, never written: a plain save (⌘S, a
    // library-switch flush, close) must not create a package. Only a dirty
    // draft materializes; explicit user actions call `ensureMaterialized`.
    if (this.isDraft && this.saves.dirty) {
      const prepared = await this.materializeLocked();
      if (!prepared.ok) {
        // `not-found` covers a missing library and a target folder that was
        // moved/removed after "New note here": both mean the destination is
        // gone and nothing was written.
        const code: SaveFailureCode =
          prepared.code === 'library-missing' || prepared.code === 'not-found'
            ? 'not-found'
            : prepared.code === 'locked'
              ? 'lock-lost'
              : 'unknown';
        return {
          ok: false,
          changed: false,
          revision: this.document.revision,
          code,
          error: prepared.message,
        };
      }
    }
    const result = await this.gateway.save(this.packagePath, options);
    if (result.ok && result.packagePath !== undefined) {
      this.adoptPackagePath(result.packagePath);
    }
    return result;
  }

  /** Canonical document at the current revision. */
  get document(): Document {
    return this.session.canonical;
  }

  /** The session's one anchor-resolution index, read by every surface. */
  get anchorIndex(): AnchorIndex {
    return this.anchorIndexOverride ?? this.session.anchorIndex;
  }

  /** Image assets observed missing/changed in this open session. */
  get assetAvailability(): AssetAvailabilityIndex {
    return this.availability;
  }

  private replaceAvailability(entries: readonly AssetAvailability[] | undefined): void {
    const next: Record<string, AssetAvailabilityState> = {};
    for (const entry of entries ?? []) {
      if (entry.state !== 'available') next[entry.id] = entry.state;
    }
    this.availability = next;
  }

  /** Merge availability reported by the command that just changed an asset. */
  private mergeAvailability(
    entries: readonly AssetAvailability[] | undefined,
    document: Document,
  ): void {
    if (entries === undefined || entries.length === 0) {
      // A record removal still has to drop its stale available/missing entry,
      // but an ordinary command keeps the same object for memo stability.
      const stale = Object.keys(this.availability).filter(
        (id) => document.assets[id] === undefined,
      );
      if (stale.length > 0) {
        const next = { ...this.availability };
        for (const id of stale) delete next[id];
        this.availability = next;
      }
      return;
    }
    const next = { ...this.availability };
    for (const entry of entries) {
      if (entry.state === 'available') delete next[entry.id];
      else next[entry.id] = entry.state;
    }
    for (const id of Object.keys(next)) {
      if (document.assets[id] === undefined) delete next[id];
    }
    this.availability = next;
  }

  /** What the last user-visible operation touched; drives undo/redo routing. */
  get lastHistoryOperation(): 'text' | 'structural' | null {
    return this.session.lastHistoryOperation;
  }

  get title(): string {
    return this.document.title;
  }

  get editable(): boolean {
    return this.status === 'editable';
  }

  /** True while canonical content or the editor buffer is ahead of disk. */
  get dirty(): boolean {
    return this.saves.dirty;
  }

  get saveState(): SaveState {
    return this.saves.saveState;
  }

  get saveError(): string | null {
    return this.saves.saveError;
  }

  /** Typed, persistent failure that owns the recovery surface. */
  get saveFailure(): SaveFailure | null {
    return this.saves.saveFailure;
  }

  get canUndoStructural(): boolean {
    return this.session.canUndoStructural;
  }

  get canRedoStructural(): boolean {
    return this.session.canRedoStructural;
  }

  get canUndoText(): boolean {
    return this.editor?.can().undo() ?? false;
  }

  get canRedoText(): boolean {
    return this.editor?.can().redo() ?? false;
  }

  /** The mounted TipTap editor, or null before attach/dispose. */
  get editor(): Editor | null {
    return this.projection.attached;
  }

  /** Record that a text undo/redo was applied through this runtime. */
  markTextHistory(): void {
    this.session.markTextHistory();
  }

  /** Non-consuming check for a pending restore point. */
  get hasRestore(): boolean {
    return this.restorePoint !== null;
  }

  get restore(): RestorePoint | null {
    const point = this.restorePoint;
    this.restorePoint = null;
    return point;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  notify(): void {
    this.seq += 1;
    for (const listener of this.listeners) listener();
  }

  /** Lightweight subscription fired only when the mounted TipTap editor changes. */
  subscribeActiveEditor(listener: () => void): () => void {
    this.editorListeners.add(listener);
    return () => {
      this.editorListeners.delete(listener);
    };
  }

  private notifyEditorListeners(): void {
    for (const listener of this.editorListeners) listener();
  }

  /**
   * Legacy repair: give every empty chapter one top-level block. Empty
   * chapters are now valid and render with an "Add top-level block" row; this
   * loop remains for documents written by older builds and must never stop at
   * the first empty chapter.
   */
  async ensureChaptersHaveBlocks(): Promise<void> {
    if (this.ensuredBlocks || !this.editable) return;
    this.ensuredBlocks = true;
    const emptyChapterIds = this.document.chapters
      .filter((chapter) => chapter.topLevelBlockIds.length === 0)
      .map((chapter) => chapter.id);
    if (emptyChapterIds.length === 0) return;
    let created = false;
    for (const chapterId of emptyChapterIds) {
      const outcome = await this.applyStructural({
        type: 'block.create',
        placement: { kind: 'top-level', chapterId },
      });
      if (outcome.ok) created = true;
    }
    if (created) await this.saveNow();
  }

  /**
   * Explicit stale-lock takeover. The main process refuses a live lock, so
   * this only succeeds after the user pressed "Take over lock" in the banner.
   * The runtime keeps its package path, selection, and mounted editor; only
   * the writable state, canonical document, and lock metadata are replaced.
   */
  async takeOverLock(): Promise<{ ok: boolean; message?: string; details?: string }> {
    if (this.readOnlyReason !== 'stale-lock') {
      return { ok: false, message: 'This note isn’t waiting on a stale lock.' };
    }
    const result = await this.gateway.takeOverLock(this.packagePath);
    if (!result.ok) {
      return {
        ok: false,
        message: result.message,
        ...(result.details === undefined ? {} : { details: result.details }),
      };
    }
    if (result.snapshot.status !== 'editable') {
      return { ok: false, message: 'The note reopened read-only. The lock wasn’t taken over.' };
    }
    this.applyReopenedSnapshot(result.snapshot);
    return { ok: true };
  }

  private applyReopenedSnapshot(snapshot: OpenDocumentSnapshot): void {
    this.saves.clearTimers();
    this.status = snapshot.status;
    this.readOnlyReason = snapshot.readOnlyReason;
    this.lock = snapshot.lock;
    this.replaceAvailability(snapshot.assetAvailability);
    this.anchorIndexOverride = null;
    this.pendingSingleBlockCommits.clear();
    this.session.reset(snapshot.document);
    this.validateSelectedAnchor();
    this.version += 1;
    this.saves.reset();
    this.repairNotice = null;
    this.editor?.setEditable(this.editable);
    this.rebuildEditor(this.selectedBlockId, { resetHistory: true });
    this.notify();
  }

  attachEditor(editor: Editor | null): void {
    this.projection.attach(editor);
    this.notifyEditorListeners();
  }

  setSingleBlockMode(enabled: boolean): void {
    if (this.singleBlockMode === enabled) return;
    this.singleBlockMode = enabled;
    if (!enabled) {
      this.activeEditorBlockId = null;
      this.focusRequest = null;
    }
    this.notify();
  }

  clearFocusRequest(seq: number): void {
    if (this.focusRequest === null || this.focusRequest.seq !== seq) return;
    this.focusRequest = null;
  }

  attachBlockEditor(blockId: string | null, editor: Editor | null): void {
    this.activeEditorBlockId = blockId;
    this.projection.attach(editor);
    if (blockId === null && editor === null) {
      setEditorSelectedBlock(this, this.selectedBlockId, false);
      this.notifyEditorListeners();
      return;
    }
    if (blockId !== null) this.selectedBlockId = blockId;
    setEditorSelectedBlock(this, blockId, editor !== null);
    if (editor !== null) {
      setEditorSelectedBlock(editor, blockId, true);
    }
    this.notifyEditorListeners();
  }

  commitActiveBlockContent(blockId: string, content: ContentNode): void {
    if (!this.editable || this.saves.isDisposed) return;
    const prev = this.document.blocks[blockId];
    if (prev === undefined) return;
    if (JSON.stringify(prev.content) === JSON.stringify(content)) return;
    const nextDocument: Document = {
      ...this.document,
      blocks: {
        ...this.document.blocks,
        [blockId]: { ...prev, content },
      },
    };
    this.session.replaceDocument(nextDocument);
    this.anchorIndexOverride = this.anchorIndex.update(nextDocument);
    this.pendingSingleBlockCommits.add(blockId);
    this.saves.noteStructuralChange();
    this.version += 1;
    this.notify();
    this.scheduleSave();
  }

  noteEditorUpdate(): void {
    if (!this.editable) return;
    this.session.markTextHistory();
    // A failed save stays visible and authoritative; typing does not downgrade
    // the status back to a plain "Unsaved changes".
    this.saves.noteTextEdit();
    // A draft materializes on the first keystroke, not on the 800 ms autosave.
    // The task commits the editor buffer first, so the typed text is in the
    // first package write.
    if (this.isDraft && this.draftMaterializing === null) {
      void this.ensureMaterialized();
    }
  }

  /**
   * Schedule an autosave. While a save failure is active, the failure owns the
   * retry schedule (backoff); ordinary edits must not hammer the disk.
   */
  scheduleSave(delay = 800): void {
    this.saves.scheduleSave(delay);
  }

  commitContent(): Promise<void> {
    return this.session.queue.run(async () => {
      await this.commitContentInternal();
    });
  }

  private async commitContentInternal(options?: {
    recordUndoBeforeStructural?: boolean;
  }): Promise<boolean> {
    if (!this.editable || this.saves.isDisposed) return true;
    if (this.singleBlockMode) {
      const changes: ContentChange[] = [];
      const activeId = this.activeEditorBlockId;
      if (this.editor !== null && activeId !== null) {
        const block = this.document.blocks[activeId];
        if (block !== undefined) {
          const merged = blockContentFromEditorJson(
            block.content,
            this.editor.getJSON() as PMNode,
          );
          if (this.session.contentChanged(activeId, merged)) {
            changes.push({ blockId: activeId, content: merged });
          }
          notifyEditorCommitSync(this.editor, merged, {
            recordUndo: options?.recordUndoBeforeStructural === true,
          });
          this.pendingSingleBlockCommits.delete(activeId);
        }
      }
      for (const pendingId of this.pendingSingleBlockCommits) {
        const block = this.document.blocks[pendingId];
        if (block !== undefined) {
          changes.push({ blockId: pendingId, content: block.content });
        }
      }
      this.pendingSingleBlockCommits.clear();
      if (changes.length === 0) return true;
      return this.session.commitContent(changes);
    }
    if (this.editor === null) return true;
    // A text selection can span block boundaries; deleting it can remove whole
    // branchBlocks from the ProseMirror buffer. The canonical document is the
    // source of truth, so restore it instead of committing an emptied canvas.
    if (this.reconcileEditor(this.selectedBlockId)) return true;
    const extracted = this.projection.extractBodies();
    const changes: ContentChange[] = [];
    for (const [blockId, value] of extracted) {
      const block = this.document.blocks[blockId];
      if (block === undefined) continue;
      const merged = withBody(block.content, value.content);
      if (this.session.contentChanged(blockId, merged)) {
        changes.push({ blockId, content: merged });
      }
    }
    if (changes.length === 0) return true;
    // The session owns the canonical apply loop: a content commit can change
    // derived anchor state (resolved → broken → resolved), and the session
    // bumps the revision and notifies before the disk save so inline warnings,
    // callouts, and the health chip all update from the same content revision.
    return this.session.commitContent(changes);
  }

  /** Commit and write immediately (⌘S); the SaveCoordinator owns the state. */
  async saveNow(): Promise<void> {
    return this.saves.saveNow();
  }

  /**
   * Deliberate recovery for `external-modification`: write this window's
   * content over the file that changed on disk. The caller must have shown the
   * non-default overwrite confirmation first.
   */
  async overwriteExternal(): Promise<{ ok: boolean; message?: string }> {
    return this.saves.overwriteExternal();
  }

  /** Explicit Retry from the recovery surface: restart the backoff sequence. */
  async retrySave(): Promise<void> {
    return this.saves.retrySave();
  }

  /**
   * Write the current canonical content into a new package via the native
   * dialog. The original file is untouched. A successful copy clears the
   * failure and re-enables autosave, per the recovery contract.
   */
  async saveCopy(): Promise<SaveCopyResult> {
    return this.saves.saveCopy();
  }

  /**
   * Restore one listed backup as a new copy through the main process. The
   * native destination dialog and the package write happen there; this window's
   * canonical document and save failure are deliberately left unchanged.
   */
  async restoreBackup(sourcePath: string): Promise<RestoreBackupResult> {
    return this.session.queue.run(() => this.gateway.restoreBackup(this.packagePath, sourcePath));
  }

  /**
   * Reopen the canonical package from disk. Discards unsaved renderer edits;
   * callers must confirm first. The store lock is released and reacquired in
   * the main process.
   */
  async reloadFromDisk(): Promise<{ ok: boolean; message?: string; details?: string }> {
    return this.session.queue.run(async () => {
      this.saves.clearTimers();
      const wasEditable = this.editable;
      const result = await this.gateway.reloadDocument(this.packagePath);
      if (!result.ok) {
        return {
          ok: false,
          message: result.message,
          ...(result.details === undefined ? {} : { details: result.details }),
        };
      }
      this.status = result.snapshot.status;
      this.readOnlyReason = result.snapshot.readOnlyReason;
      this.lock = result.snapshot.lock;
      this.replaceAvailability(result.snapshot.assetAvailability);
      // Reload replaces the canonical document: old structural inverses and
      // text history no longer describe it.
      this.session.reset(result.snapshot.document);
      this.validateSelectedAnchor();
      this.version += 1;
      this.saves.reset();
      // A Recheck can turn a read-only open into an editable one; the mounted
      // editor must gain editability, not only the runtime status. Only touch
      // the editor when the mode actually changed: setEditable emits an update
      // that would schedule an unnecessary save on an ordinary external reload.
      if (this.editable !== wasEditable) this.editor?.setEditable(this.editable);
      this.rebuildEditor(this.selectedBlockId, { resetHistory: true });
      this.reconcileEditor(this.selectedBlockId);
      this.notify();
      return { ok: true };
    });
  }

  /** Commit the editor buffer to the core store without writing to disk. */
  async commitPending(): Promise<void> {
    this.saves.clearPendingCommit();
    await this.commitContent();
  }

  /** Commit and write immediately (⌘S, close tab, explicit flush). */
  async flush(): Promise<void> {
    await this.saveNow();
  }

  /**
   * Apply one command while the queue holds. Callers must already be inside
   * `queue.run`; committing text first keeps the command's base revision exact.
   */
  private async runCommandInternal(command: DocumentCommand): Promise<ApplyResult> {
    if (this.singleBlockMode) {
      await this.commitContentInternal({ recordUndoBeforeStructural: true });
    }
    const result = await this.session.execute(command);
    if (result.ok && result.document !== undefined) {
      this.mergeAvailability(result.assetAvailability, result.document);
    }
    return result;
  }

  /**
   * Drop manual-break hints whose block no longer exists (`docs/design/
   * manual-breaks.md` §7). The override is not part of the document history, so
   * the prune is **recomputed from the current document** after every structural
   * commit and is never replayed through undo. A hint whose block still exists
   * but is no longer a row leader stays: the `Breaks` list warns instead.
   *
   * Public so the `Breaks` section can also clean up a stale id that an older
   * build or an external edit left behind (no-op when the list is already
   * clean).
   */
  pruneManualBreaks(): void {
    const state = useSettingsStore.getState();
    const override = pageOverrideFor(state, this.packagePath, this.document.id);
    const ids = override?.manualBreakBeforeBlockIds;
    if (ids === undefined || ids.length === 0) return;
    const next = pruneManualBreakIds(ids, new Set(Object.keys(this.document.blocks)));
    if (next.length === ids.length) return;
    state.setPageSettingsOverride(
      this.packagePath,
      withManualBreakIds(override, next),
      this.document.id,
    );
  }

  private async acceptStructural(
    document: Document,
    inverse: DocumentCommand | null | undefined,
    focusBlockId: string | null,
    options: { rebuild?: boolean; undoFocusBlockId?: string | null } = {},
  ): Promise<void> {
    const focus = this.projection.captureFocusContext();
    // One inverse per user action; any new structural command invalidates
    // structural redo, including the destructive commands whose inverse is
    // still phase 3b work.
    this.session.acceptStructural(document, inverse, {
      focusBlockId: options.undoFocusBlockId,
    });
    this.pruneManualBreaks();
    this.validateSelectedAnchor();
    if (options.rebuild !== false) {
      const target =
        focusBlockId !== null && document.blocks[focusBlockId] !== undefined
          ? focusBlockId
          : this.projection.resolveFocusContext(focus);
      this.rebuildEditor(target, { restore: focus, resetHistory: true });
    } else {
      this.projection.clearTextHistory();
    }
    this.notify();
    this.scheduleSave();
  }

  async applyStructural(
    command: DocumentCommand,
    options: { focusBlockId?: string | null; rebuild?: boolean } = {},
  ): Promise<ApplyOutcome> {
    return this.session.queue.run(() => this.applyStructuralLocked(command, options));
  }

  /**
   * The `applyStructural` body for callers that already hold the queue and have
   * committed the editor buffer themselves (the queue is not reentrant).
   */
  private async applyStructuralLocked(
    command: DocumentCommand,
    options: { focusBlockId?: string | null; rebuild?: boolean } = {},
  ): Promise<ApplyOutcome> {
    const result = await this.runCommandInternal(command);
    if (!result.ok || result.document === undefined) {
      return {
        ok: false,
        message: result.message ?? 'That command isn’t available right now.',
        ...(result.details === undefined ? {} : { details: result.details }),
      };
    }
    await this.acceptStructural(
      result.document,
      result.inverse,
      options.focusBlockId ?? this.selectedBlockId,
      options.rebuild === false ? { rebuild: false } : {},
    );
    this.reconcileEditor(options.focusBlockId ?? this.selectedBlockId);
    const blockId = result.created?.blockIds[0];
    const chapterId = result.created?.chapterIds[0];
    return {
      ok: true,
      ...(blockId === undefined ? {} : { blockId }),
      ...(chapterId === undefined ? {} : { chapterId }),
    };
  }

  /**
   * Insert one image asset into a block as a single user action.
   *
   * `asset.add` records the canonical metadata first (the bytes were already
   * atomically copied into the package by the main-process asset store), then
   * one `block.editContent` command inserts the image node. The asset record is
   * deliberately not a separate undo entry: undo removes the image, and an
   * unreferenced asset record is harmless until asset GC exists.
   */
  async insertImage(blockId: string, asset: Asset): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      if (this.document.blocks[blockId] === undefined) {
        return { ok: false, message: 'This block no longer exists.' };
      }
      const added = await this.runCommandInternal({ type: 'asset.add', asset });
      if (!added.ok || added.document === undefined) {
        return {
          ok: false,
          message: added.message ?? 'The image wasn’t added.',
          ...(added.details === undefined ? {} : { details: added.details }),
        };
      }
      await this.acceptStructural(added.document, null, blockId, { rebuild: false });

      const block = this.document.blocks[blockId];
      if (block === undefined) return { ok: false, message: 'This block no longer exists.' };
      const alt = asset.alt ?? defaultImageAlt(asset.originalName);
      const image = imageNodeFor({
        assetId: asset.id,
        ...(alt.length === 0 ? {} : { alt }),
        ...(asset.width === undefined ? {} : { width: asset.width }),
        ...(asset.height === undefined ? {} : { height: asset.height }),
      });
      const edited = await this.runCommandInternal({
        type: 'block.editContent',
        blockId,
        content: contentWithImage(block.content, image),
      });
      if (!edited.ok || edited.document === undefined) {
        return {
          ok: false,
          message: edited.message ?? 'The image wasn’t added.',
          ...(edited.details === undefined ? {} : { details: edited.details }),
        };
      }
      await this.acceptStructural(edited.document, edited.inverse, blockId);
      this.focusBlock(blockId);
      return { ok: true, blockId, assetId: asset.id };
    });
  }

  /**
   * Record an asset that was already copied into this package by the main
   * process (cross-document clipboard). This is metadata only: the bytes exist
   * before the record, and the caller updates the image node in the same user
   * action. Undo leaves the record behind, exactly like image insert/replace;
   * it is unreferenced until a future explicit GC pass.
   */
  async recordAsset(asset: Asset): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      const added = await this.runCommandInternal({ type: 'asset.add', asset });
      if (!added.ok || added.document === undefined) {
        return {
          ok: false,
          message: added.message ?? 'The image wasn’t added.',
          ...(added.details === undefined ? {} : { details: added.details }),
        };
      }
      await this.acceptStructural(added.document, null, this.selectedBlockId, {
        rebuild: false,
      });
      return { ok: true, assetId: asset.id };
    });
  }

  /**
   * Remove one unused asset record after its bytes reached the OS Trash (DR1b).
   *
   * `asset.remove` is the existing guarded path: it refuses a record that an
   * image node or an image anchor still names, so a cleanup race loses nothing.
   * There is deliberately no undo entry: the bytes are in the Trash and an
   * inverse `asset.add` would restore a record pointing at a missing file. The
   * Trash is the recovery path.
   */
  async removeUnusedAsset(assetId: string): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      const result = await this.runCommandInternal({ type: 'asset.remove', assetId });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The image couldn’t be removed.');
      }
      await this.acceptStructural(result.document, null, this.selectedBlockId, {
        rebuild: false,
      });
      return { ok: true, assetId };
    });
  }

  /**
   * Commit one block body edited in the Page Edit overlay.
   *
   * This is deliberately the ordinary `block.editContent` command: the
   * continuous editor buffer is committed first by the session queue, the page
   * content becomes one structural undo entry, and the hidden continuous
   * editor is rebuilt from canonical. A rejected command leaves canonical
   * content untouched; the overlay decides whether its typed buffer stays open.
   */
  async editBlockContent(blockId: string, content: ContentNode): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    if (this.document.blocks[blockId] === undefined) {
      return { ok: false, message: 'This block no longer exists.' };
    }
    return this.applyStructural(
      { type: 'block.editContent', blockId, content },
      { focusBlockId: blockId },
    );
  }

  /** Apply find-and-replace content updates across one or more blocks. */
  async replaceInBlocks(
    changes: ReadonlyArray<{ blockId: string; content: ContentNode }>,
  ): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    if (changes.length === 0) return { ok: true };
    return this.session.queue.run(async () => {
      let lastOutcome: ApplyOutcome = { ok: true };
      for (const change of changes) {
        lastOutcome = await this.applyStructuralLocked(
          { type: 'block.editContent', blockId: change.blockId, content: change.content },
          { focusBlockId: change.blockId },
        );
        if (!lastOutcome.ok) return lastOutcome;
      }
      return lastOutcome;
    });
  }

  /** Edit one image's alt text through the block content command. */
  async setImageAlt(
    blockId: string,
    path: readonly number[],
    alt: string,
  ): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      // The read happens after the pending typing is committed: deriving the
      // new content from a pre-commit canonical block would clobber the text
      // typed inside the 220 ms debounce window.
      const committed = await this.commitContentInternal();
      if (!committed) {
        return { ok: false, message: this.saveError ?? 'The pending edit wasn’t saved.' };
      }
      const block = this.document.blocks[blockId];
      if (block === undefined) return { ok: false, message: 'This block no longer exists.' };
      const content = contentWithImageAlt(block.content, path, alt.trim());
      return this.applyStructuralLocked(
        { type: 'block.editContent', blockId, content },
        { focusBlockId: blockId },
      );
    });
  }

  /**
   * Run a multi-step structural operation and collapse all undo entries it
   * pushes into a single compound undo/redo step.
   */
  async runUndoBatch<T>(fn: () => Promise<T>): Promise<T> {
    const startDepth = this.session.undoStackDepth();
    try {
      return await fn();
    } finally {
      this.session.collapseUndoBatch(startDepth);
    }
  }

  /** Set or clear one image's normalized crop rectangle through block content. */
  async setImageCrop(
    blockId: string,
    path: readonly number[],
    crop: { x: number; y: number; width: number; height: number } | null,
  ): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      const committed = await this.commitContentInternal();
      if (!committed) {
        return { ok: false, message: this.saveError ?? 'The pending edit wasn’t saved.' };
      }
      const block = this.document.blocks[blockId];
      if (block === undefined) return { ok: false, message: 'This block no longer exists.' };
      const content = contentWithImageCrop(block.content, path, crop);
      return this.applyStructuralLocked(
        { type: 'block.editContent', blockId, content },
        { focusBlockId: blockId },
      );
    });
  }

  /** Set or clear one image's relative display scale (0.15..1) through block content. */
  async setImageScale(
    blockId: string,
    path: readonly number[],
    scale: number | null,
  ): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      const committed = await this.commitContentInternal();
      if (!committed) {
        return { ok: false, message: this.saveError ?? 'The pending edit wasn’t saved.' };
      }
      const block = this.document.blocks[blockId];
      if (block === undefined) return { ok: false, message: 'This block no longer exists.' };
      const content = contentWithImageScale(block.content, path, scale);
      return this.applyStructuralLocked(
        { type: 'block.editContent', blockId, content },
        { focusBlockId: blockId },
      );
    });
  }

  /** Set or clear one image's horizontal alignment (`left` | `center`) through block content. */
  async setImageAlign(
    blockId: string,
    path: readonly number[],
    align: 'left' | 'center' | null,
  ): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      const committed = await this.commitContentInternal();
      if (!committed) {
        return { ok: false, message: this.saveError ?? 'The pending edit wasn’t saved.' };
      }
      const block = this.document.blocks[blockId];
      if (block === undefined) return { ok: false, message: 'This block no longer exists.' };
      const content = contentWithImageAlign(block.content, path, align);
      return this.applyStructuralLocked(
        { type: 'block.editContent', blockId, content },
        { focusBlockId: blockId },
      );
    });
  }

  /**
   * Replace the asset behind one existing image node.
   *
   * The asset record is added first so the new image renders immediately; the
   * image content edit is the single structural inverse. Alt text survives, and
   * every image anchor keeps its old assetId, so resolution reports
   * `asset-changed` instead of silently reattaching the region to the new bytes.
   */
  async replaceImage(
    blockId: string,
    path: readonly number[],
    asset: Asset,
  ): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      const added = await this.runCommandInternal({ type: 'asset.add', asset });
      if (!added.ok || added.document === undefined) {
        return {
          ok: false,
          message: added.message ?? 'The image wasn’t added.',
          ...(added.details === undefined ? {} : { details: added.details }),
        };
      }
      await this.acceptStructural(added.document, null, blockId, { rebuild: false });

      const block = this.document.blocks[blockId];
      if (block === undefined) return { ok: false, message: 'This block no longer exists.' };
      const edited = await this.runCommandInternal({
        type: 'block.editContent',
        blockId,
        content: contentWithImageAsset(block.content, path, asset),
      });
      if (!edited.ok || edited.document === undefined) {
        return {
          ok: false,
          message: edited.message ?? 'The image wasn’t replaced.',
          ...(edited.details === undefined ? {} : { details: edited.details }),
        };
      }
      await this.acceptStructural(edited.document, edited.inverse, blockId);
      this.focusBlock(blockId);
      return { ok: true, blockId, assetId: asset.id };
    });
  }

  /** Create one block and return the ID the core command actually created. */
  private async createBlockNow(
    command: DocumentCommand,
    options: { undoFocusBlockId?: string | null } = {},
  ): Promise<ApplyOutcome> {
    const result = await this.runCommandInternal(command);
    if (!result.ok || result.document === undefined) {
      return failedOutcome(result, 'The block wasn’t created.');
    }
    const createdId = result.created?.blockIds[0] ?? null;
    if (createdId === null) {
      console.warn('[noteforest] block.create returned no created block ID; rebuilding the editor');
      await this.acceptStructural(result.document, result.inverse, null, {
        undoFocusBlockId: options.undoFocusBlockId,
      });
      this.reconcileEditor(null);
      return { ok: true };
    }
    await this.acceptStructural(result.document, result.inverse, createdId, {
      rebuild: false,
      undoFocusBlockId: options.undoFocusBlockId,
    });
    if (this.singleBlockMode) {
      this.expandAncestors(createdId);
      this.selectedBlockId = createdId;
      setEditorSelectedBlock(this, createdId, true);
      this.focusRequest = {
        blockId: createdId,
        placement: 'end',
        scroll: true,
        seq: ++this.focusSeq,
      };
      this.version += 1;
      this.notify();
      return { ok: true, blockId: createdId };
    }
    let inserted = false;
    try {
      inserted = this.projection.insertCreatedBlock(createdId);
    } catch (error) {
      console.warn('[noteforest] targeted block insertion failed', error);
      inserted = false;
    }
    if (!inserted) this.rebuildEditor(createdId);
    this.reconcileEditor(createdId);
    return { ok: true, blockId: createdId };
  }

  private createBlock(
    command: DocumentCommand,
    options: { undoFocusBlockId?: string | null } = {},
  ): Promise<ApplyOutcome> {
    return this.session.queue.run(() => this.createBlockNow(command, options));
  }

  /**
   * Branch from the current editor selection as one user action.
   *
   * The binding was derived from the editor buffer; `runCommandInternal`
   * commits that buffer first, so the canonical content and the adapter's
   * node paths are the same revision before the composite command runs. One
   * structural inverse removes/restores the anchor, block and branch without
   * an optimistic local mark. Formula NodeSelections use the atomic
   * whole-formula binding, a range inside a code block uses the atomic code
   * binding plus its explicit selector, and text carets/ranges keep the text
   * path.
   */
  async branchFromSelection(selection: BranchSelectionAnchor): Promise<ApplyOutcome> {
    const command: DocumentCommand =
      selection.kind === 'formula'
        ? {
            type: 'branch.createFromSelection',
            blockId: selection.blockId,
            kind: 'formula',
            binding: selection.binding,
            selector: selection.selector,
            target: { kind: 'new' },
            role: 'primary',
          }
        : selection.kind === 'code'
          ? {
              type: 'branch.createFromSelection',
              blockId: selection.blockId,
              kind: 'code',
              binding: selection.binding,
              selector: selection.selector,
              target: { kind: 'new' },
              role: 'primary',
            }
          : selection.kind === 'image'
            ? {
                type: 'branch.createFromSelection',
                blockId: selection.blockId,
                kind: 'image',
                binding: selection.binding,
                selector: selection.selector,
                target: { kind: 'new' },
                role: 'primary',
              }
            : {
                type: 'branch.createFromSelection',
                blockId: selection.blockId,
                kind: 'text',
                binding: selection.binding,
                target: { kind: 'new' },
                role: 'primary',
              };
    return this.session.queue.run(async () => {
      const result = await this.runCommandInternal(command);
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The branch wasn’t created.');
      }
      const blockId = result.created?.blockIds[0] ?? null;
      const anchorId = result.created?.anchorIds[0];
      await this.acceptStructural(result.document, result.inverse, blockId, {
        undoFocusBlockId: selection.blockId,
      });
      if (this.singleBlockMode && blockId !== null) {
        this.selectedBlockId = blockId;
        setEditorSelectedBlock(this, blockId, true);
        this.focusRequest = {
          blockId,
          placement: 'end',
          scroll: true,
          seq: ++this.focusSeq,
        };
        this.version += 1;
        this.notify();
      } else {
        this.reconcileEditor(blockId);
      }
      return {
        ok: true,
        ...(blockId === null ? {} : { blockId }),
        ...(anchorId === undefined ? {} : { anchorId }),
      };
    });
  }

  async addChild(parentId: string): Promise<ApplyOutcome> {
    return this.createBlock(
      {
        type: 'block.create',
        placement: { kind: 'child', parentBlockId: parentId },
      },
      { undoFocusBlockId: parentId },
    );
  }

  async addSibling(blockId: string): Promise<ApplyOutcome> {
    return this.createBlock(
      {
        type: 'block.create',
        placement: { kind: 'sibling', siblingBlockId: blockId, after: true },
      },
      { undoFocusBlockId: blockId },
    );
  }

  /**
   * Extract a non-empty ProseMirror selection inside `blockId` into a new
   * direct child block, removing the selected slice from `blockId`.
   */
  async extractSelectionToChild(
    blockId: string,
    range?: { from: number; to: number },
  ): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    const editor = this.editor;
    if (editor === null) {
      return { ok: false, message: 'No active editor.' };
    }
    const from = range?.from ?? editor.state.selection.from;
    const to = range?.to ?? editor.state.selection.to;
    if (from >= to) {
      return { ok: false, message: 'Select some text first.' };
    }
    if (!this.singleBlockMode) {
      const blockIdAt = (pos: number): string | null => {
        const $pos = editor.state.doc.resolve(pos);
        for (let d = $pos.depth; d > 0; d -= 1) {
          const node = $pos.node(d);
          if (node.type.name === 'branchBlock') {
            const id = node.attrs['blockId'];
            return typeof id === 'string' ? id : null;
          }
        }
        return null;
      };
      if (blockIdAt(from) !== blockId || blockIdAt(to) !== blockId) {
        return { ok: false, message: 'Selection must stay inside one block.' };
      }
    } else if (this.activeEditorBlockId !== blockId) {
      return { ok: false, message: 'Selection must stay inside one block.' };
    }
    const childDocPm = buildExtractedChildDoc(editor.state.doc, from, to);
    if (childDocPm === null) {
      return { ok: false, message: 'Select some text first.' };
    }
    const childContent = pmToContent(childDocPm);

    const parentBlock = this.document.blocks[blockId];
    if (parentBlock === undefined) {
      return { ok: false, message: 'This block no longer exists.' };
    }
    const nextState = deleteExtractedRange(editor.state, from, to);
    let updatedParentContent: ContentNode;
    if (this.singleBlockMode) {
      updatedParentContent = blockContentFromEditorJson(
        parentBlock.content,
        nextState.doc.toJSON() as PMNode,
      );
    } else {
      const extracted = this.projection.extractBodiesFrom(nextState.doc).get(blockId);
      if (extracted === undefined) {
        return { ok: false, message: 'Could not extract the updated parent block.' };
      }
      updatedParentContent = withBody(parentBlock.content, extracted.content);
    }

    return this.session.queue.run(async () => {
      // Flush pending typing onto its own undo entry BEFORE capturing
      // `startDepth` so undoing the extraction never erases prior typing.
      await this.commitContentInternal({ recordUndoBeforeStructural: true });
      const startDepth = this.session.undoStackDepth();
      const edited = await this.runCommandInternal({
        type: 'block.editContent',
        blockId,
        content: updatedParentContent,
      });
      if (!edited.ok || edited.document === undefined) {
        return failedOutcome(edited, 'Could not update the parent block.');
      }
      await this.acceptStructural(edited.document, edited.inverse, blockId);

      const created = await this.runCommandInternal({
        type: 'block.create',
        content: childContent,
        placement: { kind: 'child', parentBlockId: blockId },
      });
      if (!created.ok || created.document === undefined) {
        return failedOutcome(created, 'Could not create the child block.');
      }
      const createdId = created.created?.blockIds[0] ?? null;
      await this.acceptStructural(created.document, created.inverse, createdId, {
        undoFocusBlockId: blockId,
      });
      this.session.collapseUndoBatch(startDepth);
      this.reconcileEditor(createdId);
      if (createdId !== null) {
        this.focusBlock(createdId);
        this.selectBlock(createdId);
      }
      return {
        ok: true,
        ...(createdId === null ? {} : { blockId: createdId }),
      };
    });
  }

  /** Canonical split caret for the block menu and structural actions. */
  caretLocation(): BlockCaretLocation | null {
    return this.editor === null ? null : blockCaretLocation(this.editor);
  }

  /**
   * Split the block at the current caret. One typed command covers content,
   * anchor migration, branch sources, and placement; one structural inverse
   * restores the pre-split identity. Focus moves to the new block.
   */
  async splitAtCaret(blockId: string): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const caret = this.caretLocation();
      if (caret === null) {
        return {
          ok: false,
          message: 'Place the caret in a text block first.',
        };
      }
      if (caret.blockId !== blockId) {
        return { ok: false, message: 'The caret must be in the same block.' };
      }
      const result = await this.runCommandInternal({
        type: 'block.split',
        blockId,
        at: { nodePath: caret.nodePath, offset: caret.offset },
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The block wasn’t split.');
      }
      const newBlockId = result.created?.blockIds[0] ?? null;
      await this.acceptStructural(result.document, result.inverse, newBlockId, {
        undoFocusBlockId: blockId,
      });
      this.reconcileEditor(newBlockId);
      if (newBlockId !== null) {
        this.focusBlock(newBlockId);
        this.selectBlock(newBlockId);
      }
      return {
        ok: true,
        ...(newBlockId === null ? {} : { blockId: newBlockId }),
      };
    });
  }

  /**
   * Merge a block into its previous sibling (same parent port) or previous
   * top-level block (same chapter). The core plan is the single legality
   * source; focus lands at the end of the surviving block.
   */
  async mergeBlock(blockId: string): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const check = planBlockMerge(this.document, blockId);
      if (!check.ok) {
        // `planBlockMerge` speaks in engine terms ("both blocks must share the
        // same parent port…"): one short line, the plan reason in Details.
        return { ok: false, message: 'These blocks can’t be merged.', details: check.reason };
      }
      const survivorId = check.plan.intoBlockId;
      const result = await this.runCommandInternal({
        type: 'block.merge',
        blockId,
        intoBlockId: survivorId,
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The block wasn’t merged.');
      }
      await this.acceptStructural(result.document, result.inverse, survivorId);
      this.reconcileEditor(survivorId);
      this.focusBlock(survivorId, { at: 'end' });
      this.selectBlock(survivorId);
      return { ok: true, blockId: survivorId };
    });
  }

  /**
   * Link an existing block as a **reference** from a block or one of its
   * anchors. Reference edges are associative: the target keeps its primary
   * home, no chapter/top-level/primary branch record changes, and the core
   * command dedupes an exact source-target pair regardless of role. A duplicate
   * focuses the existing edge's target instead of creating a second edge.
   */
  async linkReference(input: {
    sourceBlockId: string;
    sourceAnchorId?: string;
    targetBlockId: string;
  }): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      if (input.sourceBlockId === input.targetBlockId) {
        return { ok: false, message: 'A block can’t link to itself.' };
      }
      const result = await this.runCommandInternal({
        type: 'branch.create',
        sourceBlockId: input.sourceBlockId,
        ...(input.sourceAnchorId === undefined
          ? {}
          : { sourceAnchorId: input.sourceAnchorId }),
        targetBlockId: input.targetBlockId,
        role: 'reference',
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'Couldn’t add the link.');
      }
      const branch = Object.values(result.document.branches).find(
        (candidate) =>
          candidate.targetBlockId === input.targetBlockId &&
          candidate.source.blockId === input.sourceBlockId &&
          candidate.source.anchorId === input.sourceAnchorId,
      );
      const created =
        branch !== undefined && (result.created?.branchIds ?? []).includes(branch.id);
      await this.acceptStructural(result.document, result.inverse, input.targetBlockId);
      this.reconcileEditor(input.targetBlockId);
      this.selectBlock(input.targetBlockId);
      this.focusBlock(input.targetBlockId, { select: true });
      return {
        ok: true,
        ...(branch === undefined ? {} : { branchId: branch.id }),
        duplicate: !created,
      };
    });
  }

  /**
   * Remove one reference edge. The target block, its primary home, anchors and
   * subtree are untouched; a primary branch is never deleted through this path.
   */
  async deleteReference(branchId: string): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const branch = this.document.branches[branchId];
      if (branch === undefined) {
        return { ok: false, message: 'This reference is gone.' };
      }
      if (branch.role !== 'reference') {
        return { ok: false, message: 'Only a reference link can be removed here.' };
      }
      const result = await this.runCommandInternal({
        type: 'branch.delete',
        branchId,
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The reference wasn’t removed.');
      }
      await this.acceptStructural(result.document, result.inverse, null);
      this.reconcileEditor(this.selectedBlockId);
      return { ok: true, branchId };
    });
  }

  /**
   * Apply one candidate choice. The command keys on the anchor ID only, so the
   * anchor, its outgoing branch IDs, labels, and targets all survive.
   */
  async repairAnchor(
    anchorId: string,
    selector: JsonObject,
    binding: AnchorBinding,
  ): Promise<ApplyOutcome> {
    return this.applyStructural({
      type: 'anchor.repair',
      anchorId,
      selector,
      binding,
    });
  }

  /**
   * Resolve the editor's current selection into the exact `anchor.repair`
   * command without applying it. The sheet previews this command; Confirm
   * applies it through `repairAnchor`, so the core remains the validation
   * authority and the action stays one undo entry.
   */
  async prepareRepairFromSelection(
    anchorId: string,
  ): Promise<
    | { ok: true; command: AnchorRepairCommand }
    | { ok: false; message: string }
  > {
    return this.session.queue.run(async () => {
      if (!this.editable) {
        return { ok: false, message: 'This note is open read-only.' };
      }
      const committed = await this.commitContentInternal();
      if (!committed) {
        return {
          ok: false,
          message: this.saveError ?? 'The pending edit wasn’t saved.',
        };
      }
      const anchor = this.document.anchors[anchorId];
      if (anchor === undefined) {
        return { ok: false, message: 'This anchor is gone.' };
      }
      const editor = this.editor;
      if (editor === null) {
        return { ok: false, message: 'Open the editor first.' };
      }
      const picked = branchSelectionAnchor(editor);
      if (!picked.ok) return { ok: false, message: picked.message };
      const selection = picked.selection;
      if (selection.blockId !== anchor.blockId) {
        return {
          ok: false,
          message: 'Select the new text in the anchor’s block.',
        };
      }
      if (selection.kind !== anchor.kind) {
        return {
          ok: false,
          message:
            anchor.kind === 'text'
              ? 'Select the text first.'
              : anchor.kind === 'formula'
                ? 'Select the formula first.'
                : 'Select the code first.',
        };
      }
      let selector: JsonObject;
      if (selection.kind === 'text') {
        const block = this.document.blocks[anchor.blockId];
        const derived =
          block === undefined
            ? null
            : textAnchorSelectorForBinding(block.content, selection.binding);
        if (derived === null) {
          return { ok: false, message: 'Select one continuous range.' };
        }
        selector = derived;
      } else {
        selector = selection.selector;
      }
      const command: AnchorRepairCommand = {
        type: 'anchor.repair',
        anchorId,
        selector,
        binding: selection.binding,
      };
      return { ok: true, command };
    });
  }

  /**
   * Turn every outgoing branch into a block-sourced branch and remove the
   * anchor + binding. Branch IDs, labels, and targets survive; undo restores the
   * exact anchored sources and order.
   */
  async attachAnchorToBlock(anchorId: string): Promise<ApplyOutcome> {
    const anchor = this.document.anchors[anchorId];
    if (anchor === undefined) {
      return { ok: false, message: 'This anchor is gone.' };
    }
    return this.applyStructural(
      { type: 'anchor.attachToBlock', anchorId },
      { focusBlockId: anchor.blockId },
    );
  }

  /**
   * Remove the anchor explicitly. `attach` keeps branches on the block port;
   * `delete` retires the branches and promotes primary targets. The command
   * never deletes a target block or its subtree.
   */
  async deleteAnchor(
    anchorId: string,
    branches: 'attach' | 'delete',
  ): Promise<ApplyOutcome> {
    const anchor = this.document.anchors[anchorId];
    if (anchor === undefined) {
      return { ok: false, message: 'This anchor is gone.' };
    }
    return this.applyStructural(
      { type: 'anchor.delete', anchorId, branches },
      { focusBlockId: anchor.blockId },
    );
  }

  /**
   * Remove an idle anchor (OD-2): no outgoing branch, so `anchor.delete` needs
   * no branch policy. The record and its content binding are removed in one
   * undoable structural command; the target blocks are untouched. A live anchor
   * is rejected here so the idle path can never delete a branch or its target.
   */
  async removeIdleAnchor(anchorId: string): Promise<ApplyOutcome> {
    const anchor = this.document.anchors[anchorId];
    if (anchor === undefined) {
      return { ok: false, message: 'This anchor is gone.' };
    }
    const hasOutgoing = Object.values(this.document.branches).some(
      (branch) => branch.source.anchorId === anchorId,
    );
    if (hasOutgoing) {
      return {
        ok: false,
        message: 'This anchor has branches. Remove them first.',
      };
    }
    return this.applyStructural(
      { type: 'anchor.delete', anchorId },
      { focusBlockId: anchor.blockId },
    );
  }

  /**
   * Remove exactly one branch under an anchor. A primary target becomes a
   * top-level block after its former top-level ancestor; a reference removal
   * leaves the target's home untouched. No target is deleted.
   */
  async deleteAnchorBranch(branchId: string): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const branch = this.document.branches[branchId];
      if (branch === undefined) {
        return { ok: false, message: 'This branch is gone.' };
      }
      if (branch.source.anchorId === undefined) {
        return { ok: false, message: 'This branch has no anchor.' };
      }
      const result = await this.runCommandInternal({
        type: 'branch.delete',
        branchId,
        ...(branch.role === 'primary'
          ? { targetHandling: { kind: 'promote' as const } }
          : {}),
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The branch wasn’t removed.');
      }
      await this.acceptStructural(result.document, result.inverse, branch.source.blockId);
      this.reconcileEditor(branch.source.blockId);
      return { ok: true, branchId };
    });
  }

  /**
   * Document health: remove one branch by ID, whatever its source port. Used by
   * the missing-target row, where the branch cannot be reached through the
   * anchor path because its target block is gone. A primary edge promotes the
   * target when it exists; the core command rejects the invalid-document case
   * and the sheet shows that reason. No block is deleted here.
   */
  async deleteHealthBranch(branchId: string): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const branch = this.document.branches[branchId];
      if (branch === undefined) {
        return { ok: false, message: 'This branch is gone.' };
      }
      const result = await this.runCommandInternal({
        type: 'branch.delete',
        branchId,
        ...(branch.role === 'primary'
          ? { targetHandling: { kind: 'promote' as const } }
          : {}),
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The branch wasn’t removed.');
      }
      await this.acceptStructural(
        result.document,
        result.inverse,
        this.document.blocks[branch.source.blockId] === undefined
          ? null
          : branch.source.blockId,
      );
      this.reconcileEditor(null);
      return { ok: true, branchId };
    });
  }

  /**
   * Document health: strip an inert anchor ID from one block's content.
   *
   * Only an ID with no anchor record is accepted: a live record must go through
   * `removeIdleAnchor`, `deleteAnchor`, or a repair, so this cleanup path can
   * never silently detach a real anchor. One `block.editContent` command and
   * one undo entry.
   */
  async stripOrphanAnchor(blockId: string, anchorId: string): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      // Commit the editor buffer first: the anchor check and the content read
      // must see the same canonical revision the command will apply to.
      const committed = await this.commitContentInternal();
      if (!committed) {
        return { ok: false, message: this.saveError ?? 'The pending edit wasn’t saved.' };
      }
      if (this.document.anchors[anchorId] !== undefined) {
        return {
          ok: false,
          message: 'This anchor already exists. Repair or delete it instead.',
        };
      }
      const block = this.document.blocks[blockId];
      if (block === undefined) {
        return { ok: false, message: 'This block no longer exists.' };
      }
      const content = removeAnchorBinding(block.content, anchorId);
      if (JSON.stringify(content) === JSON.stringify(block.content)) {
        return {
          ok: false,
          message: 'This anchor isn’t bound in the block any more.',
        };
      }
      // The queue is already held: no nested `applyStructural` (not reentrant).
      return this.applyStructuralLocked(
        { type: 'block.editContent', blockId, content },
        { focusBlockId: blockId },
      );
    });
  }

  /**
   * Document health: recreate the missing anchor record for an inert binding
   * from the editor selection. The stale ID is expected to be the selected
   * range, so the existing binding becomes the record's binding; the core
   * `anchor.create` command rejects a selection that would leave a second,
   * disconnected binding behind. One typed command and one undo entry.
   */
  async recreateOrphanAnchor(blockId: string, anchorId: string): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      if (this.document.anchors[anchorId] !== undefined) {
        return { ok: false, message: 'This anchor already exists.' };
      }
      const block = this.document.blocks[blockId];
      if (block === undefined) {
        return { ok: false, message: 'This block no longer exists.' };
      }
      if (!this.editable) {
        return { ok: false, message: 'This note is open read-only.' };
      }
      const committed = await this.commitContentInternal();
      if (!committed) {
        return {
          ok: false,
          message: this.saveError ?? 'The pending edit wasn’t saved.',
        };
      }
      const editor = this.editor;
      if (editor === null) {
        return { ok: false, message: 'Open the editor first.' };
      }
      const picked = branchSelectionAnchor(editor);
      if (!picked.ok) return { ok: false, message: picked.message };
      const selection = picked.selection;
      if (selection.blockId !== blockId) {
        return {
          ok: false,
          message: 'Select the unlinked range in its block first.',
        };
      }
      let selector: JsonObject;
      if (selection.kind === 'text') {
        const derived = textAnchorSelectorForBinding(block.content, selection.binding);
        if (derived === null) {
          return { ok: false, message: 'Select one continuous range.' };
        }
        selector = derived;
      } else {
        selector = selection.selector;
      }
      const result = await this.runCommandInternal({
        type: 'anchor.create',
        anchorId,
        blockId,
        kind: selection.kind,
        selector,
        binding: selection.binding,
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(
          result,
          'The anchor wasn’t recreated. Select the unlinked range itself, or remove its link first.',
        );
      }
      await this.acceptStructural(result.document, result.inverse, blockId, {
        undoFocusBlockId: selection.blockId,
      });
      if (this.singleBlockMode && blockId !== null) {
        this.selectedBlockId = blockId;
        setEditorSelectedBlock(this, blockId, true);
        this.focusRequest = {
          blockId,
          placement: 'end',
          scroll: true,
          seq: ++this.focusSeq,
        };
        this.version += 1;
        this.notify();
      } else {
        this.reconcileEditor(blockId);
      }
      return { ok: true, anchorId };
    });
  }

  /**
   * Make a reference the target's primary home and demote the old primary edge
   * to a reference. Both branch IDs survive; one structural inverse restores
   * the exact roles, order keys, and chapter slots.
   */
  makeHome(branchId: string): Promise<ApplyOutcome> {
    return this.applyRoleTransition(
      branchId,
      { type: 'branch.makeHome', branchId },
      'This reference couldn’t become the home.',
    );
  }

  /** Promote a reference and retire the target's old primary edge. */
  moveHere(branchId: string): Promise<ApplyOutcome> {
    return this.applyRoleTransition(
      branchId,
      { type: 'branch.moveHere', branchId },
      'The target wasn’t moved here.',
    );
  }

  /** Convert a primary edge to a reference; the target becomes a root. */
  demoteBranch(branchId: string): Promise<ApplyOutcome> {
    return this.applyRoleTransition(
      branchId,
      { type: 'branch.demote', branchId },
      'The branch wasn’t turned into a reference.',
    );
  }

  /**
   * Shared role-transition flow: one command, one structural inverse, focus on
   * the target block (the block whose primary home changed).
   */
  private applyRoleTransition(
    branchId: string,
    command: DocumentCommand,
    failureMessage: string,
  ): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const branch = this.document.branches[branchId];
      if (branch === undefined) {
        return { ok: false, message: 'This branch is gone.' };
      }
      const targetId = branch.targetBlockId;
      const result = await this.runCommandInternal(command);
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, failureMessage);
      }
      await this.acceptStructural(result.document, result.inverse, targetId);
      this.reconcileEditor(targetId);
      this.selectBlock(targetId);
      this.focusBlock(targetId, { select: true });
      return { ok: true, branchId };
    });
  }

  async addTopLevel(chapterId: string): Promise<ApplyOutcome> {
    return this.createBlock({
      type: 'block.create',
      placement: { kind: 'top-level', chapterId },
    });
  }

  /**
   * Create a chapter and its first top-level block as one user action.
   *
   * Both commands run inside one queue task and the structural stack receives a
   * single inverse, `chapter.delete` with `delete-blocks`, so one ⌘Z removes
   * the new chapter and its block. `chapter.delete` has no structural inverse
   * yet, so this action is not redoable (recorded as a follow-up in the phase
   * 5c report); the alternative, two stack entries, would undo the block first
   * and leave an empty chapter behind.
   */
  async createChapterWithFirstBlock(
    title: string,
    atIndex: number | undefined,
  ): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const chapterCommand: DocumentCommand = {
        type: 'chapter.create',
        title,
        ...(atIndex === undefined ? {} : { atIndex }),
      };
      const chapterResult = await this.runCommandInternal(chapterCommand);
      if (!chapterResult.ok || chapterResult.document === undefined) {
        return { ok: false, message: chapterResult.message ?? 'Couldn’t create a chapter.' };
      }
      const chapterId = chapterResult.created?.chapterIds[0];
      if (chapterId === undefined) {
        await this.acceptStructural(chapterResult.document, chapterResult.inverse, null);
        return { ok: false, message: 'The chapter wasn’t created.' };
      }
      const blockResult = await this.runCommandInternal({
        type: 'block.create',
        placement: { kind: 'top-level', chapterId },
      });
      if (!blockResult.ok || blockResult.document === undefined) {
        // Keep the created chapter undoable even though its first block failed.
        await this.acceptStructural(chapterResult.document, chapterResult.inverse, null);
        return { ok: false, message: blockResult.message ?? 'The first block wasn’t added.' };
      }
      const blockId = blockResult.created?.blockIds[0] ?? null;
      await this.acceptStructural(
        blockResult.document,
        { type: 'chapter.delete', chapterId, blockHandling: { kind: 'delete-blocks' } },
        blockId,
      );
      this.reconcileEditor(blockId);
      return {
        ok: true,
        ...(blockId === null ? {} : { blockId }),
        chapterId,
      };
    });
  }

  /**
   * Document health: delete one **empty** chapter. The core rejects a chapter
   * that still has top-level blocks, so this path can never delete content by
   * accident; one `chapter.delete` command and one undo entry.
   */
  async deleteEmptyChapter(chapterId: string): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const chapter = this.document.chapters.find((item) => item.id === chapterId);
      if (chapter === undefined) {
        return { ok: false, message: 'This chapter is gone.' };
      }
      if (chapter.topLevelBlockIds.length > 0) {
        return {
          ok: false,
          message: 'This chapter still has blocks. Move or delete them first.',
        };
      }
      const result = await this.runCommandInternal({
        type: 'chapter.delete',
        chapterId,
        blockHandling: { kind: 'reject-if-not-empty' },
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The chapter wasn’t deleted.');
      }
      await this.acceptStructural(result.document, result.inverse, null);
      this.reconcileEditor(null);
      return { ok: true, chapterId };
    });
  }

  /** Reorder a chapter up (-1) or down (+1). Undoable via inverse chapter.reorder. */
  async reorderChapter(chapterId: string, direction: -1 | 1): Promise<ApplyOutcome> {
    const index = this.document.chapters.findIndex((item) => item.id === chapterId);
    if (index < 0) return { ok: false, message: 'This chapter is gone.' };
    const toIndex = index + direction;
    if (toIndex < 0 || toIndex >= this.document.chapters.length) {
      return {
        ok: false,
        message: direction < 0 ? 'Already the first chapter.' : 'Already the last chapter.',
      };
    }
    return this.applyStructural({ type: 'chapter.reorder', chapterId, toIndex });
  }

  /**
   * Delete a chapter, either rejecting if non-empty, moving its top-level
   * blocks to another chapter, or deleting its blocks.
   */
  async deleteChapter(
    chapterId: string,
    blockHandling:
      | { kind: 'reject-if-not-empty' }
      | { kind: 'move-to-chapter'; chapterId: string }
      | { kind: 'delete-blocks' },
  ): Promise<ApplyOutcome> {
    return this.applyStructural({
      type: 'chapter.delete',
      chapterId,
      blockHandling,
    });
  }

  /**
   * Verify the ProseMirror buffer and the canonical document agree on the set
   * of block IDs. A mismatch is never kept: rebuild from canonical, drop the
   * canvas-only nodes, and surface a quiet recovery notice.
   */
  reconcileEditor(focusBlockId: string | null = null): boolean {
    if (this.singleBlockMode) {
      if (focusBlockId !== null) {
        this.focusRequest = {
          blockId: focusBlockId,
          placement: 'end',
          scroll: false,
          seq: ++this.focusSeq,
        };
      }
      this.version += 1;
      this.notify();
      return false;
    }
    if (!this.projection.reconcile(focusBlockId)) return false;
    this.notify();
    return true;
  }

  clearRepairNotice(): void {
    if (this.repairNotice === null) return;
    this.repairNotice = null;
    this.notify();
  }

  /**
   * Apply a measured right/below placement. The projection changes DOM order
   * only (right group vs below stack); canonical structure and revision stay
   * untouched. Text history is position-based, so the rebuild captures the
   * current text events and replays them through a block-relative map instead
   * of clearing them. A resize/measure pass must not steal focus when the
   * editor was idle.
   */
  applyChildPlacement(belowChildIds: ReadonlySet<string>): void {
    this.belowChildIds = new Set(belowChildIds);
    if (this.singleBlockMode) {
      this.version += 1;
      this.notify();
      return;
    }
    this.projection.applyChildPlacement(belowChildIds);
  }

  /** The Continuous measured below stack, read-only (manual-break rule). */
  get childPlacementBelowIds(): ReadonlySet<string> {
    return this.belowChildIds;
  }

  /**
   * Rebuild the editor buffer from canonical. `restore` keeps the caret in the
   * same block body; `resetHistory` clears a text stack that no longer maps.
   */
  rebuildEditor(
    focusBlockId: string | null = null,
    options: RebuildOptions = {},
  ): void {
    if (this.singleBlockMode) {
      if (focusBlockId !== null) {
        this.selectedBlockId = focusBlockId;
        setEditorSelectedBlock(this, focusBlockId, true);
        this.focusRequest = {
          blockId: focusBlockId,
          placement: 'end',
          scroll: false,
          seq: ++this.focusSeq,
        };
      }
      this.version += 1;
      this.notify();
      return;
    }
    this.projection.rebuild(focusBlockId, options);
  }

  /**
   * Record a completed single-block editing session on the structural undo
   * stack so cross-block ⌘Z undoes previous blocks' edits in chronological order.
   */
  recordBlockEditUndo(
    blockId: string,
    previousContent: ContentNode,
    currentContent: ContentNode,
  ): void {
    if (!this.singleBlockMode || !this.editable) return;
    if (this.document.blocks[blockId] === undefined) return;
    if (JSON.stringify(previousContent) === JSON.stringify(currentContent)) return;
    this.session.acceptStructural(
      this.document,
      { type: 'block.editContent', blockId, content: previousContent },
      { focusBlockId: blockId },
    );
    this.scheduleSave();
    this.version += 1;
    this.notify();
  }

  /**
   * Change the first text block's type inside one block (Text/H1/H2/H3) without
   * touching block identity. Used by the command palette so a heading can
   * always be escaped even when focus is in the palette.
   */
  setBlockType(blockId: string, level: 1 | 2 | 3 | null): boolean {
    if (this.singleBlockMode) {
      if (this.editor !== null && this.activeEditorBlockId === blockId) {
        const selection = TextSelection.atStart(this.editor.state.doc);
        const chain = this.editor.chain().focus().setTextSelection(selection.from);
        if (level === null) chain.setParagraph().run();
        else chain.setHeading({ level }).run();
        return true;
      }
      const block = this.document.blocks[blockId];
      if (block === undefined) return false;
      const nextContent = setFirstTextBlockLevel(block.content, level);
      if (nextContent === null) return false;
      void this.applyStructural(
        { type: 'block.editContent', blockId, content: nextContent },
        { focusBlockId: blockId },
      );
      return true;
    }
    const editor = this.editor;
    if (editor === null) return false;
    let blockPosition: number | null = null;
    editor.state.doc.descendants((node, position) => {
      if (blockPosition !== null) return false;
      if (node.type.name === 'branchBlock' && node.attrs['blockId'] === blockId) {
        blockPosition = position;
        return false;
      }
      return true;
    });
    if (blockPosition === null) return false;
    const $body = editor.state.doc.resolve((blockPosition as number) + 2);
    const selection = TextSelection.near($body, 1);
    const chain = editor.chain().focus().setTextSelection(selection.from);
    if (level === null) chain.setParagraph().run();
    else chain.setHeading({ level }).run();
    return true;
  }

  focusBlock(blockId: string, options: { select?: boolean; scroll?: boolean; at?: 'start' | 'end' } = {}): void {
    if (this.singleBlockMode) {
      // Navigation must reveal the target: the old projection expanded
      // collapsed ancestors itself, the single-block path has to do it here.
      this.expandAncestors(blockId);
      this.selectedBlockId = blockId;
      setEditorSelectedBlock(this, blockId, options.select !== true);
      this.focusRequest = {
        blockId,
        placement: options.at ?? 'end',
        ...(options.select === undefined ? {} : { select: options.select }),
        ...(options.scroll === undefined ? {} : { scroll: options.scroll }),
        seq: ++this.focusSeq,
      };
      this.version += 1;
      this.notify();
      return;
    }
    this.projection.focusBlock(blockId, options);
  }

  /** Expand collapsed ancestors (and enclosing chapter) so a navigation target is visible. */
  expandAncestors(blockId: string): boolean {
    const chapterId = chapterIdOf(this.document, blockId);
    const expandedChapter = chapterId !== null && this.collapsedChapters.delete(chapterId);
    const ancestors = ancestorPath(this.document, blockId)
      .slice(0, -1)
      .filter((id) => this.collapsed.has(id));
    if (!expandedChapter && ancestors.length === 0) return false;
    const expanded = new Set(ancestors);
    for (const id of expanded) this.collapsed.delete(id);
    if (!this.singleBlockMode) {
      const editor = this.editor;
      if (editor !== null) {
        const transaction = editor.state.tr;
        let changed = false;
        editor.state.doc.descendants((node, position) => {
          if (node.type.name !== 'branchBlock') return true;
          const id = node.attrs['blockId'];
          if (typeof id !== 'string' || !expanded.has(id)) return true;
          transaction.setNodeMarkup(position, undefined, { ...node.attrs, collapsed: false });
          const body = node.firstChild;
          if (body?.type.name === 'blockBody') {
            transaction.setNodeMarkup(position + 1, undefined, { ...body.attrs, collapsed: false });
          }
          changed = true;
          return true;
        });
        if (changed) {
          transaction.setMeta('addToHistory', false);
          transaction.setMeta('preventUpdate', true);
          editor.view.dispatch(transaction);
        }
      }
    }
    this.version += 1;
    this.notify();
    return true;
  }

  private anchorBranchesFor(blockId: string, anchorId: string) {
    return anchoredChildBranches(this.document, blockId).filter(
      (branch) =>
        branch.source.anchorId === anchorId &&
        this.document.blocks[branch.targetBlockId] !== undefined,
    );
  }

  private applyAnchorSelection(selection: EditorAnchorSelection): void {
    this.selectedAnchor = selection;
    this.selectionExplicit = true;
    // The same action that selects an anchor also focuses its source or target
    // in the editor. That focus emits a selection sync after this call; the
    // hold keeps the anchor until a real editor interaction clears it (pointer
    // or keyboard) or an explicit selectBlock replaces the selection.
    this.anchorFocusHold = true;
    setEditorSelectedAnchor(this, selection);
    if (this.editor !== null) setEditorSelectedAnchor(this.editor, selection);
    this.notify();
  }

  /** Drop a view-only anchor selection whose branch no longer exists. */
  private validateSelectedAnchor(): void {
    const selection = this.selectedAnchor;
    if (selection === null) return;
    const branch = this.document.branches[selection.branchId];
    const valid =
      this.document.blocks[selection.blockId] !== undefined &&
      this.document.blocks[selection.targetBlockId] !== undefined &&
      branch !== undefined &&
      branch.targetBlockId === selection.targetBlockId &&
      branch.source.blockId === selection.blockId &&
      branch.source.anchorId === selection.anchorId;
    if (valid) return;
    this.selectedAnchor = null;
    setEditorSelectedAnchor(this, null);
    if (this.editor !== null) setEditorSelectedAnchor(this.editor, null);
  }

  clearAnchorSelection(): void {
    this.anchorFocusHold = false;
    if (this.selectedAnchor === null) return;
    this.selectedAnchor = null;
    setEditorSelectedAnchor(this, null);
    if (this.editor !== null) setEditorSelectedAnchor(this.editor, null);
    this.notify();
  }

  /** Select one anchored branch; defaults to the anchor's first branch. */
  selectAnchor(
    blockId: string,
    anchorId: string,
    branchId?: string,
  ): EditorAnchorSelection | null {
    const branches = this.anchorBranchesFor(blockId, anchorId);
    if (branches.length === 0) {
      this.clearAnchorSelection();
      return null;
    }
    const branch =
      (branchId === undefined ? undefined : branches.find((item) => item.id === branchId)) ??
      branches[0];
    if (branch === undefined) return null;
    const selection: EditorAnchorSelection = {
      blockId,
      anchorId,
      branchId: branch.id,
      targetBlockId: branch.targetBlockId,
    };
    this.applyAnchorSelection(selection);
    return selection;
  }

  /** Select the anchor's first branch or advance to the next one. */
  cycleAnchor(blockId: string, anchorId: string): EditorAnchorSelection | null {
    const branches = this.anchorBranchesFor(blockId, anchorId);
    if (branches.length === 0) {
      this.clearAnchorSelection();
      return null;
    }
    const current =
      this.selectedAnchor?.blockId === blockId && this.selectedAnchor.anchorId === anchorId
        ? branches.findIndex((branch) => branch.id === this.selectedAnchor?.branchId)
        : -1;
    const branch = branches[(current + 1) % branches.length] ?? branches[0];
    if (branch === undefined) return null;
    const selection: EditorAnchorSelection = {
      blockId,
      anchorId,
      branchId: branch.id,
      targetBlockId: branch.targetBlockId,
    };
    this.applyAnchorSelection(selection);
    return selection;
  }

  /** Marker click: keep the source block selected and cycle its branches. */
  activateAnchor(blockId: string, anchorId: string): EditorAnchorSelection | null {
    if (this.selectedBlockId !== blockId) {
      this.selectedBlockId = blockId;
      setEditorSelectedBlock(this, blockId, false);
      if (this.editor !== null) setEditorSelectedBlock(this.editor, blockId, false);
    }
    this.selectionExplicit = true;
    return this.cycleAnchor(blockId, anchorId);
  }

  selectBlock(blockId: string | null): void {
    this.setBlockSelection(blockId, true);
  }

  /** Mark the interaction as a user selection before the sync reports a block. */
  markSelectionExplicit(): void {
    this.selectionExplicit = true;
  }

  private setBlockSelection(blockId: string | null, explicit: boolean): void {
    let changed = false;
    if (this.selectedBlockId !== blockId) {
      this.selectedBlockId = blockId;
      setEditorSelectedBlock(
        this,
        blockId,
        blockId !== null && this.activeEditorBlockId === blockId && this.editor !== null,
      );
      changed = true;
    }
    if (explicit || blockId === null) this.selectionExplicit = explicit && blockId !== null;
    // An explicit block selection always owns the selection. Even the anchor's
    // source or target clears the highlight; the sidebar anchor row restores it
    // by calling selectAnchor right after selectBlock, while a canvas click
    // leaves exactly one block selected.
    this.anchorFocusHold = false;
    if (this.selectedAnchor !== null) {
      this.selectedAnchor = null;
      setEditorSelectedAnchor(this, null);
      if (this.editor !== null) setEditorSelectedAnchor(this.editor, null);
      changed = true;
    }
    if (changed) this.notify();
  }

  /**
   * Block selection reported by the ProseMirror focus/selection sync. Unlike an
   * explicit selectBlock, a sync emitted by focusing an anchor's source or
   * target keeps a just-installed anchor selection. A pointer or key in the
   * editor clears the anchor first, so canvas interaction always wins.
   */
  syncEditorBlockSelection(blockId: string | null): void {
    const selection = this.selectedAnchor;
    if (
      this.anchorFocusHold &&
      selection !== null &&
      (blockId === selection.blockId || blockId === selection.targetBlockId)
    ) {
      if (this.selectedBlockId !== blockId) {
        this.selectedBlockId = blockId;
        setEditorSelectedBlock(
          this,
          blockId,
          blockId !== null && this.activeEditorBlockId === blockId && this.editor !== null,
        );
        this.notify();
      }
      return;
    }
    this.setBlockSelection(blockId, false);
  }

  async toggleCollapse(blockId: string): Promise<void> {
    const collapsed = !this.collapsed.has(blockId);
    if (collapsed) this.collapsed.add(blockId);
    else this.collapsed.delete(blockId);
    if (!this.singleBlockMode) {
      const editor = this.editor;
      if (editor !== null) {
        const transaction = editor.state.tr;
        editor.state.doc.descendants((node, position) => {
          if (node.type.name !== 'branchBlock' || node.attrs['blockId'] !== blockId) return true;
          transaction.setNodeMarkup(position, undefined, { ...node.attrs, collapsed });
          const body = node.firstChild;
          if (body?.type.name === 'blockBody') {
            transaction.setNodeMarkup(position + 1, undefined, { ...body.attrs, collapsed });
          }
          return false;
        });
        transaction.setMeta('addToHistory', false);
        transaction.setMeta('preventUpdate', true);
        editor.view.dispatch(transaction);
      }
    }
    this.version += 1;
    this.notify();
  }

  setCollapsed(ids: readonly string[]): void {
    this.collapsed.clear();
    for (const id of ids) this.collapsed.add(id);
  }

  isChapterCollapsed(chapterId: string): boolean {
    return this.collapsedChapters.has(chapterId);
  }

  toggleChapterCollapse(chapterId: string): void {
    if (this.collapsedChapters.has(chapterId)) {
      this.collapsedChapters.delete(chapterId);
    } else {
      this.collapsedChapters.add(chapterId);
    }
    this.version += 1;
    this.notify();
  }

  expandChapter(chapterId: string): boolean {
    if (!this.collapsedChapters.delete(chapterId)) return false;
    this.version += 1;
    this.notify();
    return true;
  }

  /** Collapse every block with children in one chapter (or the entire document). */
  collapseAll(chapterId?: string): number {
    const ids =
      chapterId === undefined
        ? Object.keys(this.document.blocks)
        : chapterBlockIds(this.document, chapterId);
    let changed = 0;
    for (const id of ids) {
      if (directChildIds(this.document, id).length > 0 && !this.collapsed.has(id)) {
        this.collapsed.add(id);
        changed += 1;
      }
    }
    if (changed > 0) {
      this.version += 1;
      this.notify();
    }
    return changed;
  }

  /** Expand every collapsed block (and collapsed chapter) in one chapter or the entire document. */
  expandAll(chapterId?: string): number {
    const ids =
      chapterId === undefined
        ? [...this.collapsed]
        : chapterBlockIds(this.document, chapterId);
    let changed = 0;
    for (const id of ids) {
      if (this.collapsed.delete(id)) changed += 1;
    }
    if (chapterId === undefined) {
      changed += this.collapsedChapters.size;
      this.collapsedChapters.clear();
    } else if (this.collapsedChapters.delete(chapterId)) {
      changed += 1;
    }
    if (changed > 0) {
      this.version += 1;
      this.notify();
    }
    return changed;
  }

  /** Set or clear a semantic accent color on a block (single undo step). */
  async setBlockAccent(blockId: string, accent: BlockAccent | null): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    const block = this.document.blocks[blockId];
    if (block === undefined) return { ok: false, message: 'This block no longer exists.' };
    if (blockAccentFromContent(block.content) === accent) return { ok: true, blockId };
    const content = contentWithBlockAccent(block.content, accent);
    return this.editBlockContent(blockId, content);
  }

  /**
   * Duplicate a block (and optionally its entire primary subtree) as a new
   * sibling right after `blockId`, collapsing the whole operation into one undo.
   */
  async duplicateBlock(blockId: string, includeChildren = false): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    const sourceBlock = this.document.blocks[blockId];
    if (sourceBlock === undefined) {
      return { ok: false, message: 'This block no longer exists.' };
    }
    await this.session.queue.run(() =>
      this.commitContentInternal({ recordUndoBeforeStructural: true }),
    );

    interface ClonePlan {
      content: ContentNode;
      children: ClonePlan[];
    }
    const snapshotPlan = (id: string): ClonePlan | null => {
      const blk = this.document.blocks[id];
      if (blk === undefined) return null;
      const children = includeChildren
        ? directChildIds(this.document, id)
            .map((childId) => snapshotPlan(childId))
            .filter((item): item is ClonePlan => item !== null)
        : [];
      return { content: stripCanonicalAnchors(blk.content), children };
    };
    const rootPlan = snapshotPlan(blockId);
    if (rootPlan === null) return { ok: false, message: 'This block no longer exists.' };

    return this.runUndoBatch(async () => {
      const rootOutcome = await this.applyStructural(
        {
          type: 'block.create',
          content: rootPlan.content,
          placement: { kind: 'sibling', siblingBlockId: blockId },
        },
        { focusBlockId: null },
      );
      if (!rootOutcome.ok || rootOutcome.blockId === undefined) return rootOutcome;
      const newRootId = rootOutcome.blockId;

      const createChildren = async (parentId: string, plans: readonly ClonePlan[]): Promise<void> => {
        for (const plan of plans) {
          const childOutcome = await this.applyStructural(
            {
              type: 'block.create',
              content: plan.content,
              placement: { kind: 'child', parentBlockId: parentId },
            },
            { focusBlockId: newRootId },
          );
          if (childOutcome.ok && childOutcome.blockId !== undefined && plan.children.length > 0) {
            await createChildren(childOutcome.blockId, plan.children);
          }
        }
      };
      if (rootPlan.children.length > 0) {
        await createChildren(newRootId, rootPlan.children);
      }
      this.focusBlock(newRootId);
      this.selectBlock(newRootId);
      return { ok: true, blockId: newRootId };
    });
  }

  /**
   * The copy shown when a reparent kept the old anchored primary edge as a
   * citation. One toast for every path (Indent, Outdent, Move to…), and the
   * core snapshot still restores both edges with one undo.
   */
  private citedAnchorNotice(
    incoming: ReturnType<typeof primaryParentBranch>,
  ): string | undefined {
    if (incoming === undefined || incoming.source.anchorId === undefined) return undefined;
    if (this.document.branches[incoming.id]?.role !== 'reference') return undefined;
    const sourceTitle = blockTitle(this.document.blocks[incoming.source.blockId]);
    return `Kept as a reference from “${sourceTitle}”.`;
  }

  async moveBlock(
    blockId: string,
    target:
      | { kind: 'top-level'; chapterId: string }
      | { kind: 'child'; parentBlockId: string }
      | { kind: 'sibling'; siblingBlockId: string; after?: boolean },
  ): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const oldParent = parentIdOf(this.document, blockId);
      const incoming = primaryParentBranch(this.document, blockId);
      const result = await this.runCommandInternal({
        type: 'block.move',
        blockId,
        to: target,
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The block wasn’t moved.');
      }
      await this.acceptStructural(result.document, result.inverse, null, { rebuild: false });
      this.expandAncestors(blockId);
      if (!this.projection.moveBlockNodeToNewParent(blockId, oldParent)) {
        this.rebuildEditor(blockId);
      }
      this.reconcileEditor(blockId);
      const notice = this.citedAnchorNotice(incoming);
      return notice === undefined ? { ok: true } : { ok: true, notice };
    });
  }

  /**
   * Indent: the block and its subtree become the last child of the previous
   * primary sibling. One `block.move` call, one structural entry; the core
   * rejects cycles and a chapter that would become empty.
   */
  async indent(blockId: string): Promise<ApplyOutcome> {
    const check = indentTarget(this.document, blockId);
    if (!check.ok) return { ok: false, message: check.reason };
    return this.session.queue.run(async () => {
      const oldParent = parentIdOf(this.document, blockId);
      const incoming = primaryParentBranch(this.document, blockId);
      const result = await this.runCommandInternal({
        type: 'block.move',
        blockId,
        to: { kind: 'child', parentBlockId: check.parentBlockId },
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The block wasn’t indented.');
      }
      await this.acceptStructural(result.document, result.inverse, null, { rebuild: false });
      this.expandAncestors(blockId);
      if (!this.projection.moveBlockNodeToNewParent(blockId, oldParent)) {
        this.rebuildEditor(blockId);
      }
      this.reconcileEditor(blockId);
      const notice = this.citedAnchorNotice(incoming);
      return notice === undefined ? { ok: true } : { ok: true, notice };
    });
  }

  async outdent(blockId: string): Promise<ApplyOutcome> {
    const check = outdentTarget(this.document, blockId);
    if (!check.ok) return { ok: false, message: check.reason };
    return this.session.queue.run(async () => {
      const incoming = primaryParentBranch(this.document, blockId);
      const result = await this.runCommandInternal({
        type: 'block.move',
        blockId,
        to: { kind: 'sibling', siblingBlockId: check.parentBlockId, after: true },
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The block wasn’t outdented.');
      }
      await this.acceptStructural(result.document, result.inverse, null, { rebuild: false });
      if (!this.projection.moveBlockNodeToNewParent(blockId, check.parentBlockId)) {
        this.rebuildEditor(blockId);
      }
      this.reconcileEditor(blockId);
      const notice = this.citedAnchorNotice(incoming);
      return notice === undefined ? { ok: true } : { ok: true, notice };
    });
  }

  async reorderSibling(blockId: string, direction: -1 | 1): Promise<ApplyOutcome> {
    const check = reorderTarget(this.document, blockId, direction);
    if (!check.ok) return { ok: false, message: check.reason };
    return this.moveSiblingFast(blockId, check.targetBlockId, direction > 0);
  }

  async moveBlockBeforeOrAfter(
    sourceId: string,
    targetId: string,
    after: boolean,
  ): Promise<ApplyOutcome> {
    const reason = reorderPairReason(this.document, sourceId, targetId);
    if (reason !== null) return { ok: false, message: reason };
    return this.moveSiblingFast(sourceId, targetId, after);
  }

  /** Reorder siblings by moving the existing ProseMirror node (no rebuild). */
  private async moveSiblingFast(
    blockId: string,
    targetId: string,
    after: boolean,
  ): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const result = await this.runCommandInternal({
        type: 'block.move',
        blockId,
        to: { kind: 'sibling', siblingBlockId: targetId, after },
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The block wasn’t reordered.');
      }
      await this.acceptStructural(result.document, result.inverse, null, { rebuild: false });
      if (!this.projection.moveBlockNodeInEditor(blockId, targetId, after)) {
        this.rebuildEditor(blockId);
      }
      this.reconcileEditor(blockId);
      return { ok: true };
    });
  }

  async deleteBlock(
    blockId: string,
    children: 'promote' | 'delete-subtree',
  ): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const oldParent = parentIdOf(this.document, blockId);
      const siblings = siblingIds(this.document, blockId);
      const index = siblings.indexOf(blockId);
      const fallback = siblings[index - 1] ?? siblings[index + 1] ?? oldParent;
      const result = await this.runCommandInternal({ type: 'block.delete', blockId, children });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The block wasn’t deleted.');
      }
      await this.acceptStructural(result.document, result.inverse, null, { rebuild: false });
      if (!this.projection.removeBlockNodeInEditor(blockId, oldParent, children)) {
        this.rebuildEditor(fallback);
      } else if (fallback !== null) {
        this.focusBlock(fallback);
      }
      if (fallback === null) {
        this.selectBlock(null);
      }
      this.reconcileEditor(fallback);
      // The deleted block no longer exists, so `chapterIdOf` cannot resolve its
      // chapter here. Empty chapters are valid and render their own add row;
      // there is no post-delete repair to run.
      return { ok: true };
    });
  }

  async deleteBranch(blockId: string): Promise<ApplyOutcome> {
    return this.session.queue.run(async () => {
      const branch = incomingBranch(this.document, blockId);
      if (branch === undefined) return { ok: false, message: 'This block has no parent branch.' };
      const oldParent = branch.source.blockId;
      const result = await this.runCommandInternal({
        type: 'branch.delete',
        branchId: branch.id,
        targetHandling: { kind: 'promote' },
      });
      if (!result.ok || result.document === undefined) {
        return failedOutcome(result, 'The block wasn’t detached.');
      }
      await this.acceptStructural(result.document, result.inverse, null, { rebuild: false });
      if (!this.projection.moveBlockNodeToNewParent(blockId, oldParent)) {
        this.rebuildEditor(blockId);
      }
      this.reconcileEditor(blockId);
      return { ok: true };
    });
  }

  async undoStructural(): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      if (!this.editable) {
        return { ok: false, message: 'This note is open read-only.' };
      }
      // Commit the typed buffer before the stack is touched: a failed commit
      // must not consume the only undo entry, and the inverse has to apply to
      // the revision the user is looking at.
      const committed = await this.commitContentInternal();
      if (!committed) {
        return { ok: false, message: this.saveError ?? 'The pending edit wasn’t saved.' };
      }
      const focus = this.projection.captureFocusContext();
      const entry = this.session.popUndoEntry();
      if (entry === undefined) return { ok: false, message: 'Nothing to undo.' };
      const commands = [entry.command, ...(entry.batchCommands ?? [])];
      let latestDoc = this.document;
      let latestAvailability: Parameters<DocumentRuntime['mergeAvailability']>[0];
      const redoInverses: DocumentCommand[] = [];
      for (const cmd of commands) {
        const result = await this.session.apply(cmd);
        if (!result.ok || result.document === undefined) {
          this.notify();
          return failedOutcome(result, 'Undo failed.');
        }
        latestDoc = result.document;
        latestAvailability = result.assetAvailability;
        if (result.inverse !== undefined && result.inverse !== null) {
          redoInverses.push(result.inverse);
        }
      }
      this.mergeAvailability(latestAvailability, latestDoc);
      const reversedRedo = [...redoInverses].reverse();
      const [firstRedo, ...restRedo] = reversedRedo;
      this.session.acceptUndo(latestDoc, firstRedo ?? null, {
        focusBlockId: focus.blockId,
        ...(restRedo.length > 0 ? { batchCommands: restRedo } : {}),
      });
      this.validateSelectedAnchor();
      this.pruneManualBreaks();
      const focusSurvived =
        focus.blockId !== null && latestDoc.blocks[focus.blockId] !== undefined;
      const preferred =
        !focusSurvived &&
        entry.focusBlockId !== undefined &&
        entry.focusBlockId !== null &&
        latestDoc.blocks[entry.focusBlockId] !== undefined
          ? entry.focusBlockId
          : null;
      const target = preferred ?? this.projection.resolveFocusContext(focus);
      if (target !== null) {
        this.selectedBlockId = target;
        setEditorSelectedBlock(this, target, this.activeEditorBlockId === target && this.editor !== null);
      }
      this.rebuildEditor(target, { restore: focus, resetHistory: true });
      this.reconcileEditor(target);
      this.notify();
      this.scheduleSave();
      return { ok: true };
    });
  }

  async redoStructural(): Promise<ApplyOutcome> {
    if (!this.editable) {
      return { ok: false, message: 'This note is open read-only.' };
    }
    return this.session.queue.run(async () => {
      if (!this.editable) {
        return { ok: false, message: 'This note is open read-only.' };
      }
      const committed = await this.commitContentInternal();
      if (!committed) {
        return { ok: false, message: this.saveError ?? 'The pending edit wasn’t saved.' };
      }
      const focus = this.projection.captureFocusContext();
      const entry = this.session.popRedoEntry();
      if (entry === undefined) return { ok: false, message: 'Nothing to redo.' };
      const commands = [entry.command, ...(entry.batchCommands ?? [])];
      let latestDoc = this.document;
      let latestAvailability: Parameters<DocumentRuntime['mergeAvailability']>[0];
      const undoInverses: DocumentCommand[] = [];
      for (const cmd of commands) {
        const result = await this.session.apply(cmd);
        if (!result.ok || result.document === undefined) {
          this.notify();
          return failedOutcome(result, 'Redo failed.');
        }
        latestDoc = result.document;
        latestAvailability = result.assetAvailability;
        if (result.inverse !== undefined && result.inverse !== null) {
          undoInverses.push(result.inverse);
        }
      }
      this.mergeAvailability(latestAvailability, latestDoc);
      const reversedUndo = [...undoInverses].reverse();
      const [firstUndo, ...restUndo] = reversedUndo;
      this.session.acceptRedo(latestDoc, firstUndo ?? null, {
        focusBlockId: focus.blockId,
        ...(restUndo.length > 0 ? { batchCommands: restUndo } : {}),
      });
      this.validateSelectedAnchor();
      this.pruneManualBreaks();
      const preferred =
        entry.focusBlockId !== undefined &&
        entry.focusBlockId !== null &&
        latestDoc.blocks[entry.focusBlockId] !== undefined
          ? entry.focusBlockId
          : null;
      const target = preferred ?? this.projection.resolveFocusContext(focus);
      if (target !== null) {
        this.selectedBlockId = target;
        setEditorSelectedBlock(this, target, this.activeEditorBlockId === target && this.editor !== null);
      }
      this.rebuildEditor(target, { restore: focus, resetHistory: true });
      this.reconcileEditor(target);
      this.notify();
      this.scheduleSave();
      return { ok: true };
    });
  }

  /** Test/diagnostic hook: rebuild the editor after a real structural change. */
  benchmarkFullReflow(count = 8): void {
    if (!this.singleBlockMode && this.editor === null) return;
    const original = this.document;
    for (let index = 0; index < count; index += 1) {
      const chapters = original.chapters.map((chapter, chapterIndex) =>
        chapterIndex === 0
          ? {
              ...chapter,
              topLevelBlockIds:
                index % 2 === 0
                  ? [...chapter.topLevelBlockIds].reverse()
                  : [...chapter.topLevelBlockIds],
            }
          : chapter,
      );
      this.session.replaceDocument({ ...original, chapters });
      if (this.singleBlockMode) {
        const start = performance.now();
        this.version += 1;
        this.notify();
        recordPerf('reflow', performance.now() - start);
      } else {
        this.rebuildEditor(null);
      }
    }
    this.session.replaceDocument(original);
    if (this.singleBlockMode) {
      this.version += 1;
      this.notify();
    } else {
      this.rebuildEditor(null);
    }
  }

  dispose(): void {
    this.saves.dispose();
    this.listeners.clear();
    this.projection.attach(null);
  }
}
