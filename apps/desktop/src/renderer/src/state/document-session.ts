/**
 * Canonical document session.
 *
 * Owns the state that must never diverge between the editor, the save
 * coordinator, and the main-process store:
 *
 * - the canonical `Document` and its monotonic `revision`;
 * - the per-document serial queue that keeps content commits and structural
 *   commands mutually exclusive (so a command's base revision is exact);
 * - the structural undo/redo stacks and `lastHistoryOperation`;
 * - typed command application, inverse acceptance, and the content-commit
 *   bookkeeping (per-block content hashes);
 * - the canonical change hooks the composition root wires to its structure
 *   version and UI notification (S2-4 live health depends on this order).
 *
 * The session deliberately owns no editor, DOM, view state, timers, or save
 * policy: the runtime supplies those through `DocumentSessionPorts`, and the
 * gateway is the only platform access. It never calls `window.noteforest`.
 *
 * Base-revision semantics are unchanged from the runtime implementation this
 * was extracted from: every command runs inside the queue, `execute` commits
 * the editor buffer first, and the canonical document/revision advance only
 * from the gateway result the main process produced for that exact state.
 */

import type {
  AnchorIndex,
  AssetAvailabilityIndex,
  ContentNode,
  Document,
  DocumentCommand,
} from '@noteforest/core';
import { buildAnchorIndex } from '@noteforest/core';
import type { ApplyResult, SaveFailureCode } from '../../../shared/api';
import { createSerialQueue, type SerialQueue } from '../lib/serial-queue';
import type { DocumentGateway } from './document-gateway';

/** One already-merged block body that differs from canonical content. */
export interface ContentChange {
  readonly blockId: string;
  /** Canonical root content (unknown root data preserved, children replaced). */
  readonly content: ContentNode;
}

/** What the last user-visible operation touched; drives undo/redo routing. */
export type HistoryOperation = 'text' | 'structural';

/** One structural undo/redo entry plus an optional focus restoration target. */
export interface StructuralHistoryEntry {
  readonly command: DocumentCommand;
  /** Additional commands for a compound batch entry (applied after `command`). */
  readonly batchCommands?: readonly DocumentCommand[];
  readonly focusBlockId?: string | null;
}

/**
 * Collaborators the composition root supplies. The session never touches the
 * editor, the save coordinator, or UI state directly.
 */
export interface DocumentSessionPorts {
  /**
   * The document key at call time. A draft starts as `draft:<id>` and becomes a
   * real package path after materialization; the session never caches it.
   */
  packagePath(): string;
  /** Platform port; the only way commands and content commits reach the store. */
  readonly gateway: DocumentGateway;
  /** Adopt a new package path returned by a command/save (draft materialization). */
  adoptPackagePath(next: string): void;
  /** True while the document is writable. */
  isEditable(): boolean;
  /**
   * Commit the editor buffer into canonical content. Runs inside the queue and
   * returns false only after recording the failure with `recordFailure`.
   */
  commitEditor(): Promise<boolean>;
  /** Bump the canonical structure version before the caller rebuilds the editor. */
  bumpVersion(): void;
  /** Notify UI subscribers after a canonical change. */
  notify(): void;
  /** Save lifecycle: canonical content was committed to the core store. */
  markContentCommitted(): void;
  /** Save lifecycle: a structural command changed the canonical document. */
  noteStructuralChange(): void;
  /** Save lifecycle: record one failed command/write with its typed code. */
  recordFailure(code: SaveFailureCode, message: string, details?: string): void;
  /** Message of the current save failure, or null. */
  saveError(): string | null;
  /**
   * Session asset availability, read by the anchor index at build and on every
   * update. Image states depend on it, so an index update must read the current
   * value instead of capturing one.
   */
  assetAvailability?(): AssetAvailabilityIndex;
}

export class DocumentSession {
  /** Serializes content commits and every structural command for this document. */
  readonly queue: SerialQueue;

  private document: Document;

  /** Last accepted JSON of each block's canonical content; change detection only. */
  private readonly hashes = new Map<string, string>();

  private readonly undoStack: StructuralHistoryEntry[] = [];

  private readonly redoStack: StructuralHistoryEntry[] = [];

  private historyOperation: HistoryOperation | null = null;

  /** One anchor-resolution index for the canonical document snapshot. */
  private anchorIndexInstance: AnchorIndex;

  constructor(
    document: Document,
    private readonly ports: DocumentSessionPorts,
  ) {
    this.document = document;
    this.queue = createSerialQueue();
    this.recomputeHashes();
    this.anchorIndexInstance = buildAnchorIndex(this.document, this.anchorIndexOptions());
  }

  /** Canonical document at the current revision. */
  get canonical(): Document {
    return this.document;
  }

  /**
   * The one anchor-resolution index. Every renderer surface and the layout read
   * it; the index is refreshed before `bumpVersion`/`notify` on every canonical
   * change.
   */
  get anchorIndex(): AnchorIndex {
    return this.anchorIndexInstance;
  }

  /**
   * The exact JSON text of each block's canonical content. The anchor index
   * compares these keys instead of hashing, so no rebuild can be skipped.
   */
  blockContentKeys(): ReadonlyMap<string, string> {
    return this.hashes;
  }

  private anchorIndexOptions(): Parameters<typeof buildAnchorIndex>[1] {
    return {
      blockKeys: this.hashes,
      assetAvailabilityPort: () => this.ports.assetAvailability?.(),
    };
  }

  private refreshAnchorIndex(
    change?: Parameters<AnchorIndex['update']>[1],
  ): void {
    this.anchorIndexInstance = this.anchorIndexInstance.update(this.document, change);
  }

  /** Canonical revision the next command will be applied against. */
  get revision(): number {
    return this.document.revision;
  }

  get lastHistoryOperation(): HistoryOperation | null {
    return this.historyOperation;
  }

  get canUndoStructural(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedoStructural(): boolean {
    return this.redoStack.length > 0;
  }

  /** Record that a text undo/redo was applied through this session. */
  markTextHistory(): void {
    this.historyOperation = 'text';
  }

  /**
   * Run one typed command inside the queue after committing the editor buffer.
   * Callers must already be inside `queue.run` (or use `queue.run` themselves).
   * This is the base-revision guard: the command reaches the store only after
   * every pending text edit has been committed, so the store applies it to the
   * revision the renderer just produced.
   */
  async execute(command: DocumentCommand): Promise<ApplyResult> {
    if (!this.ports.isEditable()) {
      return { ok: false, message: 'This note is open read-only.', code: 'read-only' };
    }
    const committed = await this.ports.commitEditor();
    if (!committed) {
      return {
        ok: false,
        message: this.ports.saveError() ?? 'Could not commit the pending edit.',
        code: 'unknown',
      };
    }
    return this.apply(command);
  }

  /** Apply one command through the gateway without the editable/commit guards. */
  async apply(command: DocumentCommand): Promise<ApplyResult> {
    const result = await this.ports.gateway.apply(this.ports.packagePath(), command);
    this.adoptResultPath(result.packagePath);
    return result;
  }

  /**
   * Adopt a package path returned by the main process. This is how a draft's
   * first command can materialize the package; the document id, content, and
   * history stay exactly as they are.
   */
  private adoptResultPath(next: string | undefined): void {
    if (typeof next !== 'string' || next.length === 0) return;
    if (next === this.ports.packagePath()) return;
    this.ports.adoptPackagePath(next);
  }

  /**
   * Accept a successful structural result.
   *
   * One inverse per user action: the caller passes the single inverse the core
   * returned for the whole command (composite commands stay one entry). Any new
   * structural command invalidates structural redo, including destructive
   * commands whose inverse is not implemented yet.
   */
  acceptStructural(
    document: Document,
    inverse: DocumentCommand | null | undefined,
    options?: { focusBlockId?: string | null },
  ): void {
    this.document = document;
    if (inverse !== undefined && inverse !== null) {
      this.undoStack.push({
        command: inverse,
        ...(options?.focusBlockId === undefined ? {} : { focusBlockId: options.focusBlockId }),
      });
    }
    this.redoStack.length = 0;
    this.historyOperation = 'structural';
    this.recomputeHashes();
    this.refreshAnchorIndex({ blockKeys: this.hashes });
    this.ports.bumpVersion();
    this.ports.noteStructuralChange();
  }

  /** Current number of entries on the structural undo stack. */
  undoStackDepth(): number {
    return this.undoStack.length;
  }

  /**
   * Collapse all structural undo entries pushed since `startDepth` into one
   * compound entry executed in reverse order on undo.
   */
  collapseUndoBatch(startDepth: number): void {
    if (this.undoStack.length <= startDepth + 1) return;
    const pushed = this.undoStack.splice(startDepth);
    const reversed: DocumentCommand[] = [];
    for (let i = pushed.length - 1; i >= 0; i -= 1) {
      const entry = pushed[i]!;
      reversed.push(entry.command);
      if (entry.batchCommands !== undefined) {
        reversed.push(...entry.batchCommands);
      }
    }
    const [first, ...rest] = reversed;
    if (first === undefined) return;
    const focusBlockId = pushed[0]?.focusBlockId;
    this.undoStack.push({
      command: first,
      ...(rest.length > 0 ? { batchCommands: rest } : {}),
      ...(focusBlockId === undefined ? {} : { focusBlockId }),
    });
  }

  /** Pop the next structural undo entry. A rejected inverse is dropped by the
   * caller (it is not pushed back), so one broken entry can never hide older
   * history.
   */
  popUndoEntry(): StructuralHistoryEntry | undefined {
    return this.undoStack.pop();
  }

  /** Pop the next structural redo entry. */
  popRedoEntry(): StructuralHistoryEntry | undefined {
    return this.redoStack.pop();
  }

  /**
   * Pop the next structural inverse. A rejected inverse is dropped by the
   * caller (it is not pushed back), so one broken entry can never hide older
   * history.
   */
  popUndo(): DocumentCommand | undefined {
    return this.popUndoEntry()?.command;
  }

  /** Pop the next structural redo command. */
  popRedo(): DocumentCommand | undefined {
    return this.popRedoEntry()?.command;
  }

  /** Accept a successful undo: the returned inverse(s) become one redo entry. */
  acceptUndo(
    document: Document,
    inverse: DocumentCommand | null | undefined,
    options?: { focusBlockId?: string | null; batchCommands?: readonly DocumentCommand[] },
  ): void {
    this.document = document;
    if (inverse !== undefined && inverse !== null) {
      this.redoStack.push({
        command: inverse,
        ...(options?.batchCommands !== undefined && options.batchCommands.length > 0
          ? { batchCommands: options.batchCommands }
          : {}),
        ...(options?.focusBlockId === undefined ? {} : { focusBlockId: options.focusBlockId }),
      });
    }
    this.historyOperation = 'structural';
    this.recomputeHashes();
    this.refreshAnchorIndex({ blockKeys: this.hashes });
    this.ports.bumpVersion();
    this.ports.noteStructuralChange();
  }

  /** Accept a successful redo: the returned inverse(s) become one undo entry. */
  acceptRedo(
    document: Document,
    inverse: DocumentCommand | null | undefined,
    options?: { focusBlockId?: string | null; batchCommands?: readonly DocumentCommand[] },
  ): void {
    this.document = document;
    if (inverse !== undefined && inverse !== null) {
      this.undoStack.push({
        command: inverse,
        ...(options?.batchCommands !== undefined && options.batchCommands.length > 0
          ? { batchCommands: options.batchCommands }
          : {}),
        ...(options?.focusBlockId === undefined ? {} : { focusBlockId: options.focusBlockId }),
      });
    }
    this.historyOperation = 'structural';
    this.recomputeHashes();
    this.refreshAnchorIndex({ blockKeys: this.hashes });
    this.ports.bumpVersion();
    this.ports.noteStructuralChange();
  }

  /** True when the merged content differs from the last accepted content. */
  contentChanged(blockId: string, content: ContentNode): boolean {
    return this.hashes.get(blockId) !== JSON.stringify(content);
  }

  /**
   * Commit already-merged content changes through the gateway.
   *
   * Each change is one `block.editContent` command; a failure records the typed
   * save failure and stops immediately, leaving earlier changes accepted
   * exactly as the store accepted them. Only a successful pass bumps the
   * canonical version and notifies: a content commit can change derived anchor
   * state (resolved → broken → resolved), and inline warnings, callouts, and the
   * health chip must update from the same content revision before the disk save.
   */
  async commitContent(changes: readonly ContentChange[]): Promise<boolean> {
    if (changes.length === 0) return true;
    let documentChanged = false;
    const acceptedBlockIds: string[] = [];
    for (const change of changes) {
      const result = await this.apply({
        type: 'block.editContent',
        blockId: change.blockId,
        content: change.content,
      });
      if (!result.ok) {
        // Keep the two codes a command can report with a real user meaning: a
        // read-only open and a missing destination (a vanished library or a
        // removed "New note here" target). Everything else stays generic.
        const code: SaveFailureCode =
          result.code === 'read-only' || result.code === 'not-found'
            ? result.code
            : 'unknown';
        // The accepted prefix is canonical: make its derived anchor state
        // coherent before the failure callback can notify a surface.
        if (acceptedBlockIds.length > 0) {
          this.refreshAnchorIndex({
            blockKeys: this.hashes,
            editedBlockIds: acceptedBlockIds,
          });
        }
        this.ports.recordFailure(
          code,
          result.message ?? 'Could not save the edit.',
          result.details,
        );
        return false;
      }
      if (result.document !== undefined) {
        this.document = result.document;
        documentChanged = true;
      }
      this.hashes.set(change.blockId, JSON.stringify(change.content));
      acceptedBlockIds.push(change.blockId);
    }
    if (documentChanged) {
      this.refreshAnchorIndex({
        blockKeys: this.hashes,
        editedBlockIds: acceptedBlockIds,
      });
      this.ports.bumpVersion();
    }
    this.ports.markContentCommitted();
    if (documentChanged) this.ports.notify();
    return true;
  }

  /** Store the revision a successful disk write reported. */
  applyRevision(revision: number | undefined): void {
    if (revision === undefined) return;
    this.document = { ...this.document, revision };
    // The index describes this exact snapshot, including its revision: the
    // Page/print identity guard compares it, so advance it without rebuilding
    // any block (content keys are unchanged).
    this.refreshAnchorIndex({ blockKeys: this.hashes });
  }

  /**
   * Reload or stale-lock takeover replaced the canonical document. The old
   * structural inverses and text-history marker no longer describe it; content
   * hashes are rebuilt from the new snapshot.
   */
  reset(document: Document): void {
    this.document = document;
    this.recomputeHashes();
    this.anchorIndexInstance = buildAnchorIndex(
      this.document,
      this.anchorIndexOptions(),
    );
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.historyOperation = null;
  }

  /**
   * Diagnostic/test hook only: swap the canonical structure without touching
   * history, hashes, revision, or save bookkeeping. `benchmarkFullReflow`
   * permutes chapter order in place and restores the original document.
   */
  replaceDocument(document: Document): void {
    this.document = document;
  }

  private recomputeHashes(): void {
    this.hashes.clear();
    for (const [id, block] of Object.entries(this.document.blocks)) {
      this.hashes.set(id, JSON.stringify(block.content));
    }
  }
}
