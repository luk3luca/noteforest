/**
 * Per-block anchor index: `buildBlockAnchorIndex` and its index types.
 *
 * One index answers, in a single pass, everything the binding inspector and the
 * resolver need for one block: the plain-text projection, indexed text nodes,
 * formula/code/image node lists, and the raw anchor occurrences. Building is
 * pure; the returned index is never mutated by a builder.
 */

import type { ContentNode, JsonObject } from '../types.js';
import { isRecord, isString } from '../guards.js';
import {
  ANCHOR_IDS_ATTR,
  ANCHOR_MARK_TYPE,
  BLOCK_PARENT_TYPES,
  LEGACY_ANCHOR_ID_ATTR,
  childEntries,
  type AnchorRect,
} from './shared.js';
import {
  codeBlockText,
  formulaLatex,
  imageAltText,
  imageAssetId,
  imageCrop,
  nodePathKey,
  plainTextProjection,
  type PlainTextProjection,
  type PlainTextSegment,
} from './projection.js';
import { normalizeAnchorIds, readAnchorIdsRaw } from './bindings.js';

// ---------------------------------------------------------------------------
// Content index
// ---------------------------------------------------------------------------

export interface IndexedContentNode {
  node: ContentNode;
  nodePath: number[];
  parentType: string | null;
}

export interface FormulaNodeInfo {
  node: ContentNode;
  nodePath: number[];
  latex: string;
}

export interface CodeNodeInfo {
  node: ContentNode;
  nodePath: number[];
  text: string;
}

export interface ImageNodeInfo {
  node: ContentNode;
  nodePath: number[];
  assetId: string | null;
  alt: string;
  crop: AnchorRect | null;
  blockLevel: boolean;
}

export interface AnchorOccurrence extends JsonObject {
  anchorId: string;
  nodePath: number[];
  nodeType: string;
  source: 'text-mark' | 'atomic-attr' | 'legacy-attr';
  /** Raw IDs on this binding container, including duplicates. */
  ids: string[];
  duplicateIds: boolean;
  anchorMarkCount: number;
  usedLegacy: boolean;
  legacyConflict: boolean;
}

export interface BlockAnchorIndex {
  blockId: string;
  content: ContentNode;
  projection: PlainTextProjection;
  textNodes: IndexedContentNode[];
  textNodeIndex: Map<string, number>;
  segmentByPath: Map<string, PlainTextSegment>;
  formulaNodes: FormulaNodeInfo[];
  codeNodes: CodeNodeInfo[];
  imageNodes: ImageNodeInfo[];
  occurrences: Map<string, AnchorOccurrence[]>;
  emptyAnchorMarks: Array<{ nodePath: number[] }>;
}

interface IndexBuilder {
  textNodes: IndexedContentNode[];
  formulaNodes: FormulaNodeInfo[];
  codeNodes: CodeNodeInfo[];
  imageNodes: ImageNodeInfo[];
  occurrences: Map<string, AnchorOccurrence[]>;
  emptyAnchorMarks: Array<{ nodePath: number[] }>;
}

function registerOccurrence(
  builder: IndexBuilder,
  anchorId: string,
  occurrence: AnchorOccurrence,
): void {
  const list = builder.occurrences.get(anchorId) ?? [];
  list.push(occurrence);
  builder.occurrences.set(anchorId, list);
}

function collectNodeOccurrence(
  builder: IndexBuilder,
  node: ContentNode,
  path: number[],
): void {
  if (node.type === 'text') {
    const read = readAnchorIdsRaw(node);
    if (read.anchorMarkCount > 0 && read.ids.length === 0) {
      builder.emptyAnchorMarks.push({ nodePath: [...path] });
    }
    const ids = normalizeAnchorIds(read.ids);
    for (const anchorId of ids) {
      registerOccurrence(builder, anchorId, {
        anchorId,
        nodePath: [...path],
        nodeType: node.type,
        source: 'text-mark',
        ids: read.ids,
        duplicateIds: read.duplicateIds.length > 0 || read.anchorMarkCount > 1,
        anchorMarkCount: read.anchorMarkCount,
        usedLegacy: read.usedLegacy,
        legacyConflict: read.legacyConflict,
      });
    }
    return;
  }
  const read = readAnchorIdsRaw(node);
  if (read.ids.length === 0) return;
  const source: AnchorOccurrence['source'] = read.usedLegacy ? 'legacy-attr' : 'atomic-attr';
  for (const anchorId of normalizeAnchorIds(read.ids)) {
    registerOccurrence(builder, anchorId, {
      anchorId,
      nodePath: [...path],
      nodeType: node.type,
      source,
      ids: read.ids,
      duplicateIds: read.duplicateIds.length > 0,
      anchorMarkCount: read.anchorMarkCount,
      usedLegacy: read.usedLegacy,
      legacyConflict: read.legacyConflict,
    });
  }
}

/** Cheap pre-check used by validation to skip blocks with no anchor content. */
export function contentHasAnchorBinding(content: ContentNode): boolean {
  let found = false;
  const walk = (node: ContentNode): void => {
    if (found) return;
    if (node.type === 'text') {
      const marks = Array.isArray(node.marks) ? node.marks : [];
      if (
        marks.some(
          (mark) => isRecord(mark) && isString(mark.type) && mark.type === ANCHOR_MARK_TYPE,
        )
      ) {
        found = true;
        return;
      }
    }
    if (isRecord(node.attrs)) {
      if (ANCHOR_IDS_ATTR in node.attrs || LEGACY_ANCHOR_ID_ATTR in node.attrs) {
        found = true;
        return;
      }
    }
    for (const [, child] of childEntries(node)) walk(child);
  };
  walk(content);
  return found;
}

export function buildBlockAnchorIndex(blockId: string, content: ContentNode): BlockAnchorIndex {
  const builder: IndexBuilder = {
    textNodes: [],
    formulaNodes: [],
    codeNodes: [],
    imageNodes: [],
    occurrences: new Map(),
    emptyAnchorMarks: [],
  };

  const walk = (node: ContentNode, path: number[], parentType: string | null): void => {
    collectNodeOccurrence(builder, node, path);

    if (node.type === 'text' || node.type === 'inlineMath') {
      if (node.type === 'text') {
        builder.textNodes.push({ node, nodePath: [...path], parentType });
      } else {
        builder.formulaNodes.push({ node, nodePath: [...path], latex: formulaLatex(node) });
      }
      return;
    }
    if (node.type === 'mathBlock') {
      builder.formulaNodes.push({ node, nodePath: [...path], latex: formulaLatex(node) });
      return;
    }
    if (node.type === 'codeBlock') {
      builder.codeNodes.push({ node, nodePath: [...path], text: codeBlockText(node) });
      return;
    }
    if (node.type === 'image') {
      const blockLevel = parentType === null || BLOCK_PARENT_TYPES.has(parentType);
      builder.imageNodes.push({
        node,
        nodePath: [...path],
        assetId: imageAssetId(node),
        alt: imageAltText(node),
        crop: imageCrop(node),
        blockLevel,
      });
      return;
    }
    for (const [index, child] of childEntries(node)) {
      walk(child, [...path, index], node.type);
    }
  };

  walk(content, [], null);
  const projection = plainTextProjection(content);
  const textNodeIndex = new Map<string, number>();
  for (const [index, entry] of builder.textNodes.entries()) {
    textNodeIndex.set(nodePathKey(entry.nodePath), index);
  }
  const segmentByPath = new Map<string, PlainTextSegment>();
  for (const segment of projection.segments) {
    if (segment.kind === 'text') {
      segmentByPath.set(nodePathKey(segment.nodePath), segment);
    }
  }
  return {
    blockId,
    content,
    projection,
    textNodes: builder.textNodes,
    textNodeIndex,
    segmentByPath,
    formulaNodes: builder.formulaNodes,
    codeNodes: builder.codeNodes,
    imageNodes: builder.imageNodes,
    occurrences: builder.occurrences,
    emptyAnchorMarks: builder.emptyAnchorMarks,
  };
}
