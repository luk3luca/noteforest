/**
 * Context-menu entry construction and dialog opening for blocks, chapters, tabs and library.
 *
 * Split from  (R-08a); behavior and exports are unchanged.
 */

import { anchoredChildBranches, planBlockMerge, planBlockSplit, primaryParentBranch, subtreeBlockIds, type Branch } from '@noteforest/core';
import { BLOCK_ACCENTS, blockAccentFromContent } from '../lib/block-accent';
import { isInsideBlockquote, unwrapEnclosingBlockquote } from '../lib/blockquote';
import { imageActionLabel, imageAnchorAuthoringGate, imageAuthoringDisabledSuffix, imageClipboardHtml, imagesInContent, type ContentImage } from '../lib/image';
import { writeClipboardHtml } from '../lib/clipboard';
import { type DocumentRuntime } from '../state/runtime';
import { MANUAL_BREAK_LABEL, continuousRowLeaderIds, manualBreakMenuState, pageRowLeaderIds, withManualBreakIds } from '../lib/manual-breaks';
import { type MenuEntry } from '../state/shell';
import {
  editingEnabledFor,
  pageSettingsAuthoringEnabled,
  readOnlyReasonSuffix,
  readOnlyReasonTitle,
} from '../lib/editability';
import { anchorIsWarning, anchorQuote, anchorState, blockCount, blockTitle, countWords, directChildIds, incomingBranch, incomingReferenceBranches, outgoingReferenceBranches } from '../lib/tree';
import { beginImageAnchorAuthoring, beginImageCropAuthoring } from '../lib/image-authoring';
import { requestBlockDelete } from './tabs';
import { captureTextTarget, classifyEditorContextTarget, ensureCellSelection, tableMenuEntries, textMenuEntries } from '../lib/editor-context-menu';
import { commitPageEdit } from '../page/page-edit-state';
import { errorToast } from '../lib/toast-details';
import { getRuntime, registerRuntime } from '../state/registry';
import { indentTarget, outdentTarget } from '../lib/indent';
import { insertImageFromDialog, replaceImageFromDialog } from '../lib/image-insert';
import { isDraftKey } from '../../../shared/drafts';
import { pageOverrideFor, useSettingsStore } from '../state/settings';
import { printPageModelSnapshot } from '../page/print-model-registry';
import { reorderTarget } from '../lib/reorder';
import { shortcutHint } from '../../../shared/shortcuts';
import { toast } from 'sonner';
import { shell, activeRuntime, report, blockedByReadMode } from './shared.js';
import { libraryMutationsEnabled } from './vault.js';

function readOnlySafeMenuEntry(entry: MenuEntry): boolean {
  if (entry.separator === true) return true;
  return (
    entry.id === 'focus' ||
    entry.id === 'collapse' ||
    entry.id === 'toggle-chapter-collapse' ||
    entry.id === 'collapse-all-chapter' ||
    entry.id === 'expand-all-chapter' ||
    entry.id.endsWith('-copy') ||
    // Page settings, not document content: the entry states its own Read gate
    // and a " — Read mode" rewrite here would duplicate the reason.
    entry.id === 'manual-break' ||
    entry.id === 'text-copy' ||
    entry.id === 'text-select-all' ||
    entry.id.startsWith('anchor-select-') ||
    entry.id.startsWith('anchor-cycle-') ||
    entry.id.startsWith('reference-open-') ||
    entry.id.startsWith('reference-back-')
  );
}

/**
 * Disable every mutating context-menu entry in Read mode and say why. The
 * whitelist is intentionally narrow: an unknown/new entry is treated as
 * mutating until it is proven navigation. Copy/Select All are text actions,
 * not document mutations, so Read keeps them usable.
 */
function gateMenuEntries(
  entries: MenuEntry[],
  editingEnabled: boolean,
  suffix: string,
): MenuEntry[] {
  if (editingEnabled) return entries;
  return entries.map((entry) => {
    if (entry.children !== undefined) {
      return {
        ...entry,
        children: gateMenuEntries(entry.children, editingEnabled, suffix),
      };
    }
    if (readOnlySafeMenuEntry(entry)) return entry;
    return {
      ...entry,
      label: `${entry.label}${suffix}`,
      disabled: true,
      onSelect: undefined,
    };
  });
}

/**
 * Make home / Move here entries for one outgoing reference. The core command
 * enforces the same preconditions; the menu disables the action and explains
 * why when the promotion is illegal (OD-7 root target, primary cycle).
 */
function referenceActionEntries(runtime: DocumentRuntime, branch: Branch): MenuEntry[] {
  if (branch.role !== 'reference') return [];
  const document = runtime.document;
  const targetTitle = blockTitle(document.blocks[branch.targetBlockId]);
  const targetIsRoot = primaryParentBranch(document, branch.targetBlockId) === undefined;
  const createsCycle = subtreeBlockIds(document, branch.targetBlockId).includes(
    branch.source.blockId,
  );
  const homeDisabled = targetIsRoot || createsCycle;
  const homeLabel = targetIsRoot
    ? 'Make home — target is already a root (use Move here)'
    : createsCycle
      ? 'Make home — would create a cycle'
      : `Make home: ${targetTitle}`;
  const moveLabel = createsCycle
    ? 'Move here — would create a cycle'
    : `Move here: ${targetTitle}`;
  return [
    {
      id: `reference-home-${branch.id}`,
      label: homeLabel,
      disabled: homeDisabled,
      ...(homeDisabled ? {} : { onSelect: () => report(runtime.makeHome(branch.id)) }),
    },
    {
      id: `reference-move-${branch.id}`,
      label: moveLabel,
      disabled: createsCycle,
      ...(createsCycle ? {} : { onSelect: () => report(runtime.moveHere(branch.id)) }),
    },
    {
      id: `reference-remove-${branch.id}`,
      label: `Remove reference to ${targetTitle}`,
      onSelect: () => report(runtime.deleteReference(branch.id)),
    },
  ];
}

/** Context menu for one reference chip (the source side of the edge). */
export function openReferenceMenu(
  branchId: string,
  anchor: { x: number; y: number },
): void {
  const runtime = activeRuntime();
  if (runtime === null) return;
  const branch = runtime.document.branches[branchId];
  if (branch === undefined) return;
  const entries: MenuEntry[] = [
    {
      id: `reference-open-${branch.id}`,
      label: `See also: ${blockTitle(runtime.document.blocks[branch.targetBlockId])}`,
      onSelect: () => runtime.focusBlock(branch.targetBlockId, { select: true }),
    },
    ...(branch.role === 'reference' ? referenceActionEntries(runtime, branch) : []),
  ];
  if (entries.length === 0) return;
  shell().openContextMenu(
    anchor.x,
    anchor.y,
    gateMenuEntries(
      entries,
      editingEnabledFor(runtime, shell().viewByDoc[runtime.packagePath]),
      readOnlyReasonSuffix(runtime),
    ),
  );
}

/**
 * Image actions for one specific image node.
 *
 * `index`/`total` only shape the label: a block with several images prefixes
 * every entry with `Image N (alt)`, so the menu never silently acts on the
 * first image. The inline image menu passes `total = 1` because the surface
 * already belongs to that image.
 */
function imageActionEntries(
  runtime: DocumentRuntime,
  blockId: string,
  image: ContentImage,
  index: number,
  total: number,
): MenuEntry[] {
  const hasAssetRecord =
    image.assetId.length > 0 && runtime.document.assets[image.assetId] !== undefined;
  const authoringGate = imageAnchorAuthoringGate({
    editable: runtime.editable,
    assetId: image.assetId,
    hasAssetRecord,
    availability: runtime.assetAvailability,
  });
  const authoringSuffix = authoringGate.allowed
    ? ''
    : imageAuthoringDisabledSuffix(authoringGate.reason);
  const prefix = total > 1 ? `${imageActionLabel(image, index)}: ` : '';
  const idBase = `image-${image.path.join('.') || '0'}`;
  return [
    {
      id: `${idBase}-copy`,
      label: `${prefix}Copy image`,
      disabled: !hasAssetRecord,
      ...(hasAssetRecord
        ? {
            onSelect: () => {
              const ok = writeClipboardHtml(imageClipboardHtml(image), image.alt || 'Image');
              if (ok) toast.success('Image copied');
              else toast.error('Could not copy the image.');
            },
          }
        : {}),
    },
    {
      id: `${idBase}-add-region`,
      label: `${prefix}Add image region…${authoringSuffix}`,
      disabled: !authoringGate.allowed,
      ...(authoringGate.allowed
        ? {
            onSelect: () =>
              beginImageAnchorAuthoring(runtime, blockId, image.path, 'region'),
          }
        : {}),
    },
    {
      id: `${idBase}-add-point`,
      label: `${prefix}Add image point…${authoringSuffix}`,
      disabled: !authoringGate.allowed,
      ...(authoringGate.allowed
        ? {
            onSelect: () =>
              beginImageAnchorAuthoring(runtime, blockId, image.path, 'point'),
          }
        : {}),
    },
    {
      id: `${idBase}-crop`,
      label: `${prefix}Crop image…`,
      disabled: !authoringGate.allowed,
      ...(authoringGate.allowed
        ? {
            onSelect: () => beginImageCropAuthoring(runtime, blockId, image.path),
          }
        : {}),
    },
    {
      id: `${idBase}-replace`,
      label: `${prefix}Replace image…`,
      disabled: !runtime.editable,
      ...(runtime.editable
        ? {
            onSelect: () =>
              void replaceImageFromDialog(runtime, blockId, image.path),
          }
        : {}),
    },
    {
      id: `${idBase}-alt`,
      label: `${prefix}Edit image alt text…`,
      onSelect: () =>
        shell().openDialog({
          kind: 'image-alt' as const,
          blockId,
          path: image.path,
          assetId: image.assetId,
          alt: image.alt,
        }),
    },
  ];
}

/**
 * Per-image context menu opened from an image node's own action button. The
 * path comes from the clicked node view, so two images in one block each act on
 * their own node.
 */
export function openImageMenu(
  blockId: string,
  path: readonly number[],
  anchor: { x: number; y: number },
): void {
  const runtime = activeRuntime();
  if (runtime === null) return;
  const block = runtime.document.blocks[blockId];
  if (block === undefined) return;
  const images = imagesInContent(block.content);
  const index = images.findIndex(
    (image) =>
      image.path.length === path.length &&
      image.path.every((value, position) => value === path[position]),
  );
  const image = images[index];
  if (image === undefined) return;
  shell().openContextMenu(
    anchor.x,
    anchor.y,
    gateMenuEntries(
      imageActionEntries(runtime, blockId, image, index, 1),
      editingEnabledFor(runtime, shell().viewByDoc[runtime.packagePath]),
      readOnlyReasonSuffix(runtime),
    ),
  );
}

/**
 * Manual breaks are **page settings**, not document content (`docs/design/
 * manual-breaks.md` §4): the per-document override lives outside the document
 * and is not an undo entry. `pageSettingsAuthoringEnabled` is the one gate: the
 * same rule in both layouts, disabled in Read and read-only documents.
 */
function manualBreakAuthoringEnabled(runtime: DocumentRuntime): boolean {
  return pageSettingsAuthoringEnabled(runtime, shell().viewByDoc[runtime.packagePath]);
}

/**
 * The row-leader rule for the current layout (`docs/design/manual-breaks.md`
 * §3). Page is exact from the mounted page model. Continuous has no page model
 * by design (R2a), so it uses the measured right/below placement the renderer
 * already owns; a callout is never offered there because Page can place it in
 * the parent's right lane (mode A, F11).
 */
function isManualBreakRowLeader(runtime: DocumentRuntime, blockId: string): boolean {
  const document = runtime.document;
  const layout = shell().viewByDoc[runtime.packagePath]?.layout ?? 'continuous';
  if (layout === 'page') {
    const snapshot = printPageModelSnapshot(runtime.packagePath);
    if (snapshot !== null && snapshot.layout.revision === document.revision) {
      return pageRowLeaderIds(snapshot.layout).has(blockId);
    }
  }
  const topLevelIds = new Set<string>();
  for (const chapter of document.chapters) {
    for (const id of chapter.topLevelBlockIds) topLevelIds.add(id);
  }
  const calloutIds = new Set<string>();
  for (const id of Object.keys(document.blocks)) {
    if (incomingBranch(document, id)?.source.anchorId !== undefined) calloutIds.add(id);
  }
  return continuousRowLeaderIds({
    topLevelIds,
    calloutIds,
    belowIds: runtime.childPlacementBelowIds,
  }).has(blockId);
}

/** The one `Start on a new page` entry, with its four states. */
function manualBreakEntry(runtime: DocumentRuntime, blockId: string): MenuEntry {
  const stored = useSettingsStore
    .getState()
    .resolvedPageSettings(runtime.packagePath, runtime.document.id).manualBreakBeforeBlockIds;
  const state = manualBreakMenuState({
    blockId,
    document: runtime.document,
    rowLeader: isManualBreakRowLeader(runtime, blockId),
    stored,
  });
  const readOnly = !manualBreakAuthoringEnabled(runtime);
  const disabled = readOnly || state.disabled;
  const reason = readOnly ? readOnlyReasonTitle(runtime) : state.reason;
  return {
    id: 'manual-break',
    label: MANUAL_BREAK_LABEL,
    checked: state.checked,
    ...(disabled ? { disabled: true } : {}),
    ...(reason === null ? {} : { description: reason }),
    ...(disabled ? {} : { onSelect: () => setManualBreak(blockId, !state.checked) }),
  };
}

/**
 * Write the per-document `manualBreakBeforeBlockIds` override (deduped and
 * normalized by the settings store). The global default stays `[]` by contract.
 * The Page Edit overlay is committed first, exactly like every other Page
 * settings write, so the toggle never paginates an uncommitted buffer.
 */
export function setManualBreak(blockId: string, enabled: boolean): void {
  const runtime = activeRuntime();
  if (runtime === null || !manualBreakAuthoringEnabled(runtime)) return;
  const path = runtime.packagePath;
  const documentId = runtime.document.id;
  void commitPageEdit(path).then((committed) => {
    if (!committed) return;
    // The document may have closed while the commit awaited: never retarget the
    // write to another active document (UI Sentinel F2 identity rule).
    if (getRuntime(path) !== runtime) return;
    if (runtime.document.blocks[blockId] === undefined) return;
    const state = useSettingsStore.getState();
    const current = state.resolvedPageSettings(path, documentId).manualBreakBeforeBlockIds;
    const next = enabled
      ? [...new Set([...current, blockId])]
      : current.filter((id) => id !== blockId);
    if (next.length === current.length && next.every((id, index) => id === current[index])) {
      return;
    }
    state.setPageSettingsOverride(
      path,
      withManualBreakIds(pageOverrideFor(state, path, documentId), next),
      documentId,
    );
  });
}

/**
 * Reveal one stored break: Page turns to the page that holds the block,
 * Continuous reveals the block through the same navigation find uses.
 */
export function navigateToManualBreak(blockId: string, pageNumber: number | null): void {
  const runtime = activeRuntime();
  if (runtime === null) return;
  if (runtime.document.blocks[blockId] === undefined) return;
  runtime.selectBlock(blockId);
  const layout = shell().viewByDoc[runtime.packagePath]?.layout ?? 'continuous';
  if (layout === 'page') {
    if (pageNumber === null) return;
    const path = runtime.packagePath;
    void commitPageEdit(path).then((committed) => {
      if (!committed || getRuntime(path) !== runtime) return;
      shell().setDocumentPage(path, pageNumber);
    });
    return;
  }
  runtime.expandAncestors(blockId);
  requestAnimationFrame(() => {
    const scope = document.querySelector('.nf-editor[data-active="true"]');
    const card = scope?.querySelector<HTMLElement>(
      `[data-block-card="${CSS.escape(blockId)}"]`,
    );
    card?.scrollIntoView({ block: 'center', inline: 'nearest' });
  });
}

/**
 * The Page card menu. It carries one navigation item and the one page-settings
 * item: shell-level block authoring is Continuous-only by design
 * (`editingEnabledFor`), so a full block menu would have every other row
 * disabled. "Open in Continuous" is navigation, not authoring, so it stays
 * available in the Read mode preview (VF item 6A).
 */
export function openPageCardMenu(blockId: string, anchor: { x: number; y: number }): void {
  const runtime = activeRuntime();
  if (runtime === null) return;
  if (runtime.document.blocks[blockId] === undefined) return;
  shell().openContextMenu(anchor.x, anchor.y, [
    {
      id: 'open-in-continuous',
      label: 'Open in Continuous',
      onSelect: () => openBlockInContinuous(blockId),
    },
    manualBreakEntry(runtime, blockId),
  ]);
}

export function openBlockMenu(
  blockId: string,
  anchor: { x: number; y: number },
  options: { target?: Element | null } = {},
): void {
  const runtime = activeRuntime();
  if (runtime === null) return;
  const block = runtime.document.blocks[blockId];
  if (block === undefined) return;
  const editingEnabled = editingEnabledFor(runtime, shell().viewByDoc[runtime.packagePath]);
  const surface =
    options.target === undefined || options.target === null
      ? 'card'
      : classifyEditorContextTarget(options.target);
  if (!editingEnabled && surface === 'prose') {
    const snapshot = captureTextTarget(options.target ?? null);
    if (snapshot !== null) {
      shell().openContextMenu(
        anchor.x,
        anchor.y,
        textMenuEntries(snapshot, { readOnly: true }),
      );
      return;
    }
  }
  const children = directChildIds(runtime.document, blockId);
  const branch = incomingBranch(runtime.document, blockId);
  const indent = indentTarget(runtime.document, blockId);
  const outdent = outdentTarget(runtime.document, blockId);
  // Reorder is port-scoped: an anchored callout moves among its anchor's
  // children, a direct child among the parent's direct children. A cross-port
  // neighbour is not a reorder target, so the entry states why instead of
  // reporting a silent success (F1).
  const moveUp = reorderTarget(runtime.document, blockId, -1);
  const moveDown = reorderTarget(runtime.document, blockId, 1);
  const images = imagesInContent(block.content);
  const imageEntries: MenuEntry[] = [];
  for (const [index, image] of images.entries()) {
    if (images.length > 1 && index > 0) {
      imageEntries.push({
        id: `sep-image-${image.path.join('.') || index}`,
        label: '',
        separator: true,
      });
    }
    imageEntries.push(
      ...imageActionEntries(
        runtime,
        blockId,
        image,
        index,
        images.length,
      ),
    );
  }
  const collapsed = runtime.collapsed.has(blockId);
  const extractRange = (() => {
    if (!editingEnabled || surface !== 'prose' || runtime.editor === null) return null;
    const sel = runtime.editor.state.selection;
    if (sel.from >= sel.to) return null;
    if (runtime.singleBlockMode) {
      return runtime.activeEditorBlockId === blockId ? { from: sel.from, to: sel.to } : null;
    }
    const blockAt = (pos: number): string | null => {
      const $pos = runtime.editor!.state.doc.resolve(pos);
      for (let d = $pos.depth; d > 0; d -= 1) {
        const node = $pos.node(d);
        if (node.type.name === 'branchBlock') {
          const id = node.attrs['blockId'];
          return typeof id === 'string' ? id : null;
        }
      }
      return null;
    };
    return blockAt(sel.from) === blockId && blockAt(sel.to) === blockId
      ? { from: sel.from, to: sel.to }
      : null;
  })();
  const caret = runtime.caretLocation();
  const splitCheck =
    caret !== null && caret.blockId === blockId
      ? planBlockSplit(runtime.document, blockId, {
          nodePath: caret.nodePath,
          offset: caret.offset,
        })
      : {
          ok: false as const,
          reason:
            caret === null
              ? 'place the caret inside this block'
              : 'the caret is in a different block',
        };
  const mergeCheck = planBlockMerge(runtime.document, blockId);
  const anchorGroups = new Map<string, { count: number; quote: string; warning: boolean }>();
  for (const anchored of anchoredChildBranches(runtime.document, blockId)) {
    const anchorId = anchored.source.anchorId;
    if (anchorId === undefined || runtime.document.blocks[anchored.targetBlockId] === undefined) {
      continue;
    }
    const group = anchorGroups.get(anchorId) ?? {
      count: 0,
      quote: anchorQuote(runtime.document, anchorId) || 'anchor',
      warning: anchorIsWarning(anchorState(runtime.anchorIndex, anchorId)),
    };
    group.count += 1;
    anchorGroups.set(anchorId, group);
  }
  const anchorEntries: MenuEntry[] = [];
  for (const [anchorId, group] of anchorGroups) {
    const label = group.warning ? 'Select unresolved anchor' : 'Select anchor';
    anchorEntries.push({
      id: `anchor-select-${anchorId}`,
      label: `${label} “${group.quote}”`,
      onSelect: () => runtime.selectAnchor(blockId, anchorId),
    });
    if (group.count > 1) {
      anchorEntries.push({
        id: `anchor-cycle-${anchorId}`,
        label: `Next branch from “${group.quote}”`,
        onSelect: () => runtime.cycleAnchor(blockId, anchorId),
      });
    }
    anchorEntries.push({
      id: `anchor-link-reference-${anchorId}`,
      label: `Link “${group.quote}” as reference…`,
      onSelect: () => shell().openDialog({ kind: 'link-reference', blockId, anchorId }),
    });
    const anchor = runtime.document.anchors[anchorId];
    const binding =
      anchor?.kind === 'image' && typeof anchor.binding === 'object' && anchor.binding !== null
        ? (anchor.binding as { kind?: unknown; nodePath?: unknown })
        : null;
    if (
      binding?.kind === 'image' &&
      Array.isArray(binding.nodePath) &&
      binding.nodePath.every((n): n is number => typeof n === 'number')
    ) {
      const imagePath = binding.nodePath;
      anchorEntries.push({
        id: `anchor-repick-${anchorId}`,
        label: `Re-pick region for “${group.quote}”…`,
        onSelect: () =>
          beginImageAnchorAuthoring(runtime, blockId, imagePath, 'region', anchorId),
      });
    }
  }

  const referenceEntries: MenuEntry[] = [];
  for (const reference of outgoingReferenceBranches(runtime.document, blockId)) {
    const targetTitle = blockTitle(runtime.document.blocks[reference.targetBlockId]);
    referenceEntries.push({
      id: `reference-open-${reference.id}`,
      label: `See also: ${targetTitle}`,
      onSelect: () => runtime.focusBlock(reference.targetBlockId, { select: true }),
    });
    referenceEntries.push(...referenceActionEntries(runtime, reference));
  }
  for (const reference of incomingReferenceBranches(runtime.document, blockId)) {
    const sourceTitle = blockTitle(runtime.document.blocks[reference.source.blockId]);
    const sourceAnchorId = reference.source.anchorId;
    const context =
      sourceAnchorId === undefined
        ? sourceTitle
        : `${sourceTitle} “${anchorQuote(runtime.document, sourceAnchorId)}”`;
    referenceEntries.push({
      id: `reference-back-${reference.id}`,
      label: `Referenced by: ${context}`,
      onSelect: () => runtime.focusBlock(reference.source.blockId, { select: true }),
    });
    referenceEntries.push({
      id: `reference-unlink-${reference.id}`,
      label: `Remove reference from ${sourceTitle}`,
      onSelect: () => report(runtime.deleteReference(reference.id)),
    });
  }

  const insertChildren: MenuEntry[] = [
    {
      id: 'insert-image',
      label: 'Insert image…',
      disabled: !runtime.editable,
      ...(runtime.editable
        ? { onSelect: () => void insertImageFromDialog(runtime, blockId) }
        : {}),
    },
    ...imageEntries,
    {
      id: 'insert-table',
      label: 'Insert table…',
      disabled: !runtime.editable,
      ...(runtime.editable
        ? {
            onSelect: () => {
              runtime.focusBlock(blockId);
              shell().openDialog({ kind: 'table-size' });
            },
          }
        : {}),
    },
  ];

  const organizeChildren: MenuEntry[] = [
    {
      id: 'split-at-caret',
      label: 'Split at caret',
      ...(splitCheck.ok ? {} : { description: 'Place the caret in a text block.' }),
      disabled: !splitCheck.ok,
      ...(splitCheck.ok
        ? { onSelect: () => report(runtime.splitAtCaret(blockId)) }
        : {}),
    },
    {
      id: 'merge-previous',
      label: 'Merge with previous',
      ...(mergeCheck.ok
        ? {}
        : { description: 'The previous block must be in the same chapter.' }),
      disabled: !mergeCheck.ok,
      ...(mergeCheck.ok
        ? { onSelect: () => report(runtime.mergeBlock(blockId)) }
        : {}),
    },
    {
      id: 'link-reference',
      label: 'Link as reference…',
      shortcut: shortcutHint('link-reference'),
      onSelect: () => shell().openDialog({ kind: 'link-reference', blockId }),
    },
    ...(branch === undefined
      ? []
      : [
          {
            id: 'demote',
            label: 'Demote to reference',
            onSelect: () => report(runtime.demoteBranch(branch.id)),
          },
          {
            id: 'detach',
            label: 'Detach from parent',
            onSelect: () => report(runtime.deleteBranch(blockId)),
          },
        ]),
    { id: 'sep-position', label: '', separator: true },
    {
      id: 'move',
      label: 'Move to…',
      onSelect: () => shell().openDialog({ kind: 'move', blockId }),
    },
    {
      id: 'move-up',
      label: 'Move up',
      description: moveUp.ok ? undefined : moveUp.reason,
      shortcut: shortcutHint('block-move-up'),
      disabled: !moveUp.ok,
      ...(moveUp.ok ? { onSelect: () => report(runtime.reorderSibling(blockId, -1)) } : {}),
    },
    {
      id: 'move-down',
      label: 'Move down',
      description: moveDown.ok ? undefined : moveDown.reason,
      shortcut: shortcutHint('block-move-down'),
      disabled: !moveDown.ok,
      ...(moveDown.ok ? { onSelect: () => report(runtime.reorderSibling(blockId, 1)) } : {}),
    },
    {
      id: 'indent',
      label: 'Indent',
      description: indent.ok ? undefined : indent.reason,
      shortcut: shortcutHint('indent'),
      disabled: !indent.ok,
      ...(indent.ok ? { onSelect: () => report(runtime.indent(blockId)) } : {}),
    },
    {
      id: 'outdent',
      label: 'Outdent',
      description: outdent.ok ? undefined : outdent.reason,
      shortcut: shortcutHint('outdent'),
      disabled: !outdent.ok,
      ...(outdent.ok ? { onSelect: () => report(runtime.outdent(blockId)) } : {}),
    },
  ];

  const linkChildren: MenuEntry[] = [
    ...anchorEntries,
    ...(anchorEntries.length > 0 && referenceEntries.length > 0
      ? [{ id: 'sep-references', label: '', separator: true }]
      : []),
    ...referenceEntries,
  ];

  const entries: MenuEntry[] = [
    {
      id: 'focus',
      label: 'Edit block',
      onSelect: () => runtime.focusBlock(blockId),
    },
    {
      id: 'add-child',
      label: 'Add child block',
      shortcut: shortcutHint('add-child'),
      onSelect: () => report(runtime.addChild(blockId)),
    },
    ...(extractRange !== null
      ? [
          {
            id: 'extract-selection-to-child',
            label: 'Move selection to child block',
            onSelect: () => report(runtime.extractSelectionToChild(blockId, extractRange)),
          },
        ]
      : []),
    {
      id: 'add-sibling',
      label: 'Add sibling block',
      shortcut: shortcutHint('add-sibling'),
      onSelect: () => report(runtime.addSibling(blockId)),
    },
    ...(children.length > 0
      ? [
          {
            id: 'collapse',
            label: collapsed ? 'Expand branch' : 'Collapse branch',
            shortcut: shortcutHint('collapse'),
            onSelect: () => report(runtime.toggleCollapse(blockId)),
          },
        ]
      : []),
    { id: 'sep-groups', label: '', separator: true },
    {
      id: 'submenu-insert',
      label: 'Insert',
      children: insertChildren,
    },
    {
      id: 'submenu-organize',
      label: 'Organize',
      children: [
        ...organizeChildren,
        { id: 'sep-duplicate', label: '', separator: true },
        {
          id: 'duplicate-block',
          label: 'Duplicate block',
          onSelect: () => report(runtime.duplicateBlock(blockId, false)),
        },
        ...(directChildIds(runtime.document, blockId).length > 0
          ? [
              {
                id: 'duplicate-subtree',
                label: 'Duplicate subtree',
                onSelect: () => report(runtime.duplicateBlock(blockId, true)),
              },
            ]
          : []),
      ],
    },
    {
      id: 'submenu-accent',
      label: 'Accent color',
      children: [
        {
          id: 'accent-none',
          label: 'None',
          checked: blockAccentFromContent(runtime.document.blocks[blockId]?.content) === null,
          onSelect: () => report(runtime.setBlockAccent(blockId, null)),
        },
        { id: 'sep-accent', label: '', separator: true },
        ...BLOCK_ACCENTS.map((accent) => ({
          id: `accent-${accent.id}`,
          label: accent.label,
          checked: blockAccentFromContent(runtime.document.blocks[blockId]?.content) === accent.id,
          onSelect: () => report(runtime.setBlockAccent(blockId, accent.id)),
        })),
      ],
    },
    ...(linkChildren.length > 0
      ? [
          {
            id: 'submenu-links',
            label: 'Links & Anchors',
            children: linkChildren,
          },
        ]
      : []),
    { id: 'sep-manual-break', label: '', separator: true },
    manualBreakEntry(runtime, blockId),
    { id: 'sep-delete', label: '', separator: true },
    {
      id: 'delete',
      label: 'Delete block',
      danger: true,
      onSelect: () => requestBlockDelete(runtime, blockId),
    },
  ];
  shell().openContextMenu(
    anchor.x,
    anchor.y,
    gateMenuEntries(
      composeContextEntries({
        surface,
        target: options.target ?? null,
        anchor,
        editingEnabled,
        editor: runtime.editor,
        blockEntries: entries,
      }),
      editingEnabled,
      readOnlyReasonSuffix(runtime),
    ),
  );
}

/**
 * One menu component, target-aware groups. Prose gets the text group plus the
 * complete block menu; a card gets the block menu; a cell gets text + table
 * commands; code and formula inputs get text only; Read text gets Copy/Select
 * All only.
 */
function composeContextEntries(input: {
  surface: ReturnType<typeof classifyEditorContextTarget>;
  target: Element | null;
  anchor: { x: number; y: number };
  editingEnabled: boolean;
  editor: DocumentRuntime['editor'];
  blockEntries: MenuEntry[];
}): MenuEntry[] {
  const snapshot = input.target === null ? null : captureTextTarget(input.target);
  const text =
    snapshot === null ? [] : textMenuEntries(snapshot, { readOnly: !input.editingEnabled });
  if (
    input.surface === 'formula-source' ||
    input.surface === 'code-language' ||
    input.surface === 'code'
  ) {
    return text;
  }
  if (input.surface === 'cell') {
    if (!input.editingEnabled) return text;
    const cellPosition = ensureCellSelection(
      input.editor,
      input.target,
      input.anchor.x,
      input.anchor.y,
    );
    return [
      ...text,
      { id: 'sep-table', label: '', separator: true },
      ...tableMenuEntries({ editor: input.editor, cellPosition }),
    ];
  }
  if (input.surface === 'prose') {
    if (!input.editingEnabled) return text;
    const editor = input.editor;
    const quoteEntries: MenuEntry[] =
      editor !== null && isInsideBlockquote(editor)
        ? [
            {
              id: 'remove-quote',
              label: 'Remove quote',
              onSelect: () => {
                unwrapEnclosingBlockquote(editor);
              },
            },
          ]
        : [];
    return [
      ...text,
      ...quoteEntries,
      { id: 'sep-text', label: '', separator: true },
      ...input.blockEntries,
    ];
  }
  return input.blockEntries;
}

export function openChapterMenu(
  chapterId: string,
  anchor: { x: number; y: number },
): void {
  const runtime = activeRuntime();
  if (runtime === null) return;
  const chapters = runtime.document.chapters;
  const chapterIndex = chapters.findIndex((chapter) => chapter.id === chapterId);
  const canMoveUp = chapterIndex > 0;
  const canMoveDown = chapterIndex >= 0 && chapterIndex < chapters.length - 1;
  const canDelete = chapters.length > 1;
  shell().openContextMenu(
    anchor.x,
    anchor.y,
    gateMenuEntries(
      [
        {
          id: 'rename-chapter',
          label: 'Rename chapter…',
          onSelect: () => shell().openDialog({ kind: 'rename-chapter', chapterId }),
        },
        {
          id: 'add-block',
          label: 'Add block',
          onSelect: () => report(runtime.addTopLevel(chapterId)),
        },
        {
          id: 'toggle-chapter-collapse',
          label: runtime.isChapterCollapsed(chapterId) ? 'Expand chapter' : 'Collapse chapter',
          onSelect: () => {
            runtime.toggleChapterCollapse(chapterId);
          },
        },
        {
          id: 'collapse-all-chapter',
          label: 'Collapse all branches',
          onSelect: () => {
            runtime.collapseAll(chapterId);
          },
        },
        {
          id: 'expand-all-chapter',
          label: 'Expand all branches',
          onSelect: () => {
            runtime.expandAll(chapterId);
          },
        },
        {
          id: 'extract-chapter',
          label: 'Extract chapter to new note',
          onSelect: () => {
            void (async () => {
              await runtime.commitPending();
              const materialized = await runtime.ensureMaterialized();
              if (!materialized.ok) {
                toast.error(materialized.message);
                return;
              }
              const result = await window.noteforest.extractChapterToNote(
                runtime.packagePath,
                chapterId,
              );
              if (!result.ok) {
                errorToast(result.message ?? 'Couldn’t extract the chapter.', result.details);
                return;
              }
              shell().setLibrary(result.library);
              if (result.snapshot !== undefined) {
                registerRuntime(result.snapshot, undefined, undefined);
                shell().openTab({
                  packagePath: result.snapshot.packagePath,
                  title: result.snapshot.document.title,
                });
                toast.success(`Extracted “${result.snapshot.document.title}” to a new note.`);
              } else {
                toast.success('Extracted chapter to a new note.');
              }
            })();
          },
        },
        { id: 'sep-chapter-reorder', label: '', separator: true },
        {
          id: 'move-chapter-up',
          label: 'Move chapter up',
          disabled: !canMoveUp,
          ...(canMoveUp
            ? { onSelect: () => report(runtime.reorderChapter(chapterId, -1)) }
            : {}),
        },
        {
          id: 'move-chapter-down',
          label: 'Move chapter down',
          disabled: !canMoveDown,
          ...(canMoveDown
            ? { onSelect: () => report(runtime.reorderChapter(chapterId, 1)) }
            : {}),
        },
        { id: 'sep-chapter-delete', label: '', separator: true },
        {
          id: 'delete-chapter',
          label: 'Delete chapter…',
          danger: true,
          disabled: !canDelete,
          ...(canDelete
            ? { onSelect: () => shell().openDialog({ kind: 'delete-chapter', chapterId }) }
            : { description: 'A note needs at least one chapter.' }),
        },
      ],
      editingEnabledFor(runtime, shell().viewByDoc[runtime.packagePath]),
      readOnlyReasonSuffix(runtime),
    ),
  );
}

export function openTabMenu(
  packagePath: string,
  anchor: { x: number; y: number },
): void {
  const tab = shell().tabs.find((item) => item.packagePath === packagePath);
  if (tab === undefined) return;
  if (tab.kind === 'markdown') {
    shell().openContextMenu(anchor.x, anchor.y, [
      {
        id: 'activate',
        label: 'Open',
        onSelect: () => shell().setActiveTab(packagePath),
      },
      {
        id: 'reveal',
        label: 'Reveal in Finder',
        onSelect: () => {
          void window.noteforest.revealMarkdownFile(packagePath).then((result) => {
            if (!result.ok) errorToast(result.message ?? 'Couldn’t reveal the file.', result.details);
          });
        },
      },
      { id: 'sep-markdown-tab', label: '', separator: true },
      {
        id: 'close',
        label: 'Close tab',
        shortcut: shortcutHint('close-tab'),
        onSelect: () => void closeTab(packagePath),
      },
    ]);
    return;
  }
  const draft = isDraftKey(packagePath);
  shell().openContextMenu(anchor.x, anchor.y, [
    {
      id: 'activate',
      label: 'Open',
      onSelect: () => shell().setActiveTab(packagePath),
    },
    {
      id: 'rename',
      label: 'Rename document…',
      onSelect: () => {
        shell().setActiveTab(packagePath);
        shell().openDialog({ kind: 'rename-document' });
      },
    },
    {
      id: 'reveal',
      label: draft ? 'Reveal in Finder — not saved yet' : 'Reveal in Finder',
      disabled: draft,
      ...(draft ? {} : { onSelect: () => void revealDocumentPath(packagePath) }),
    },
    { id: 'sep', label: '', separator: true },
    {
      id: 'close',
      label: draft ? 'Discard draft' : 'Close tab',
      shortcut: shortcutHint('close-tab'),
      onSelect: () => void closeTab(packagePath),
    },
  ]);
}

export function openLibraryMenu(
  packagePath: string,
  anchor: { x: number; y: number },
): void {
  const entry = shell().library?.documents.find(
    (document) => document.packagePath === packagePath,
  );
  if (entry?.kind === 'markdown') {
    const tab = shell().tabs.find((item) => item.packagePath === packagePath);
    const vaultEnabled = libraryMutationsEnabled();
    shell().openContextMenu(anchor.x, anchor.y, [
      {
        id: 'open',
        label: 'Open',
        onSelect: () => void openMarkdownPath(packagePath),
      },
      {
        id: 'reveal',
        label: 'Reveal in Finder',
        onSelect: () => {
          void window.noteforest.revealMarkdownFile(packagePath).then((result) => {
            if (!result.ok) errorToast(result.message ?? 'Couldn’t reveal the file.', result.details);
          });
        },
      },
      {
        id: 'move',
        label: 'Move to folder…',
        disabled: !vaultEnabled,
        ...(vaultEnabled
          ? {
              onSelect: () =>
                openMoveVaultEntryDialog({
                  path: packagePath,
                  name: packagePath.split('/').at(-1) ?? '',
                  entryKind: 'markdown',
                }),
            }
          : {}),
      },
      ...(tab === undefined
        ? []
        : [
            { id: 'sep-markdown', label: '', separator: true },
            {
              id: 'close',
              label: 'Close tab',
              shortcut: shortcutHint('close-tab'),
              onSelect: () => void closeTab(packagePath),
            },
          ]),
    ]);
    return;
  }
  const editable = entry === undefined || entry.status === 'ok';
  const missing = entry?.status === 'missing';
  const runtime = getRuntime(packagePath);
  const renameEnabled = editable && (runtime === null || runtime.editable);
  const vaultEnabled = libraryMutationsEnabled();
  shell().openContextMenu(anchor.x, anchor.y, [
    {
      id: 'open',
      label: entry !== undefined && entry.status !== 'ok' ? 'Open recovery' : 'Open',
      onSelect: () => void openPath(packagePath),
    },
    {
      id: 'reveal',
      label: 'Reveal in Finder',
      onSelect: () => void revealDocumentPath(packagePath),
    },
    ...(editable
      ? [
          {
            id: 'rename',
            label: renameEnabled
              ? 'Rename document…'
              : 'Rename document… (read-only)',
            disabled: !renameEnabled,
            ...(renameEnabled
              ? {
                  onSelect: () => {
                    void openPath(packagePath).then((opened) => {
                      if (!opened) return;
                      const current = getRuntime(packagePath);
                      if (current === null || !current.editable) {
                        toast.error('This note is open read-only.');
                        return;
                      }
                      shell().openDialog({ kind: 'rename-document' });
                    });
                  },
                }
              : {}),
          },
        ]
      : []),
    ...(missing
      ? []
      : [
          {
            id: 'move',
            label: 'Move to folder…',
            disabled: !vaultEnabled,
            ...(vaultEnabled
              ? {
                  onSelect: () =>
                    openMoveVaultEntryDialog({
                      path: packagePath,
                      name: entry?.title ?? (packagePath.split('/').at(-1) ?? ''),
                      entryKind: 'note',
                    }),
                }
              : {}),
          },
        ]),
    { id: 'sep-document', label: '', separator: true },
    ...(missing
      ? [
          {
            id: 'remove-missing',
            label: 'Remove from recents',
            onSelect: () => void requestTrashDocument(packagePath),
          },
        ]
      : [
          {
            id: 'trash',
            label: 'Move to Trash…',
            danger: true,
            onSelect: () => void requestTrashDocument(packagePath),
          },
        ]),
  ]);
}

export function currentWordCount(): { words: number; blocks: number } {
  const runtime = activeRuntime();
  if (runtime === null) return { words: 0, blocks: 0 };
  return { words: countWords(runtime.document), blocks: blockCount(runtime.document) };
}
import { closeTab, openMarkdownPath, openPath } from './tabs.js';
import { openMoveVaultEntryDialog, requestTrashDocument, revealDocumentPath } from './vault.js';
import { openBlockInContinuous } from './view.js';
