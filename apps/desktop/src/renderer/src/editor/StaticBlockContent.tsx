/**
 * Static block body renderer for inactive blocks in Continuous mode (ADR-0008).
 *
 * Renders a canonical `ContentNode` (`type: 'doc'`) into the exact `.nf-block-prose`
 * DOM structure used by the live TipTap editor, without mounting ProseMirror or
 * node views.
 */

import { memo, useMemo, type CSSProperties, type ReactNode } from 'react';
import { ImageOff } from 'lucide-react';
import {
  buildBlockAnchorIndex,
  normalizeAnchorIds,
  normalizeHighlightTone,
  validateAnchorSelector,
  type Anchor,
  type ContentMark,
  type ContentNode,
  type ImageAnchorSelector,
} from '@noteforest/core';
import { assetUrlFor } from '../lib/asset-url';
import { codeLanguageLabel, normalizeCodeLanguage } from '../lib/code-fence';
import { highlightCodeLineHtml } from '../lib/code-highlight';
import { findRanges, findSearchUnits } from '../lib/find';
import {
  alignFromImageAttrs,
  cropFromImageAttrs,
  displayRectForAnchor,
  imageAnchorKindLabel,
  scaleFromImageAttrs,
  type NormalizedRect,
} from '../lib/image-anchor';
import { renderKatexToHtml } from '../lib/katex-cache';

export interface StaticFindHighlight {
  query: string;
  wholeWord?: boolean;
  currentOccurrence?: number;
}

export interface StaticImageAnchorMarker {
  anchorId: string;
  number: number;
  point: boolean;
  display: NormalizedRect;
  label: string;
  branchCount: number;
  selected?: boolean;
}

export interface StaticBlockContentProps {
  content: ContentNode;
  blockId?: string;
  className?: string;
  /** Optional asset presence map; when omitted, non-empty assetIds render directly. */
  assets?: Readonly<Record<string, unknown>>;
  /** Optional asset integrity map (e.g. `'asset-changed'`). */
  assetAvailability?: Readonly<Record<string, string | undefined>>;
  /** Optional anchors belonging to this block (used for image region markers). */
  anchors?: readonly Anchor[];
  /** Optional precomputed image region markers (overrides `anchors` derivation). */
  imageAnchors?: readonly StaticImageAnchorMarker[];
  /** Optional branch count per anchorId for image marker labels. */
  branchCounts?: Readonly<Record<string, number>>;
  selectedAnchorId?: string | null;
  findHighlight?: StaticFindHighlight;
  onActivateAnchor?: (anchorId: string) => void;
}

interface FindHitRange {
  /** Unicode code point start offset within the node's text. */
  start: number;
  /** Unicode code point end offset within the node's text. */
  end: number;
  current: boolean;
}

interface FindHighlightMap {
  textHits: Map<string, FindHitRange[]>;
  codeHits: Map<string, FindHitRange[]>;
}

interface RenderContext {
  blockId: string;
  assets: Readonly<Record<string, unknown>> | undefined;
  assetAvailability: Readonly<Record<string, string | undefined>> | undefined;
  anchors: readonly Anchor[] | undefined;
  imageAnchors: readonly StaticImageAnchorMarker[] | undefined;
  branchCounts: Readonly<Record<string, number>> | undefined;
  selectedAnchorId: string | null;
  findHits: FindHighlightMap | null;
  onActivateAnchor: ((anchorId: string) => void) | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringAttr(attrs: Record<string, unknown> | undefined, key: string): string {
  const value = attrs?.[key];
  return typeof value === 'string' ? value : '';
}

function numberAttr(attrs: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = attrs?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function dimensionAttr(attrs: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = attrs?.[key];
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function anchorIdsOf(attrs: Record<string, unknown> | undefined): string[] {
  if (attrs === undefined) return [];
  const ids: string[] = [];
  const raw = attrs['anchorIds'];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === 'string' && entry.length > 0) ids.push(entry);
    }
  }
  const legacy = attrs['anchorId'];
  if (ids.length === 0 && typeof legacy === 'string' && legacy.length > 0) ids.push(legacy);
  return normalizeAnchorIds(ids);
}

function markAnchorIds(mark: ContentMark): string[] {
  return anchorIdsOf(isRecord(mark.attrs) ? mark.attrs : undefined);
}

function isSafeHref(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('#')
  );
}

function codeBlockText(node: ContentNode): string {
  const attrText = stringAttr(node.attrs, 'text');
  if (attrText.length > 0) return attrText;
  const collect = (current: ContentNode): string => {
    if (current.type === 'text') return current.text ?? '';
    return (current.children ?? []).map(collect).join('');
  };
  return collect(node);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildFindHighlightMap(
  content: ContentNode,
  blockId: string,
  findHighlight: StaticFindHighlight | undefined,
): FindHighlightMap | null {
  if (findHighlight === undefined || findHighlight.query.trim().length === 0) return null;
  const index = buildBlockAnchorIndex(blockId, content);
  const units = findSearchUnits(index);
  const textHits = new Map<string, FindHitRange[]>();
  const codeHits = new Map<string, FindHitRange[]>();
  let occurrence = 0;

  for (const unit of units) {
    if (unit.kind !== 'text' && unit.kind !== 'code') continue;
    const ranges = findRanges(unit.text, findHighlight.query, findHighlight.wholeWord ?? false);
    if (ranges.length === 0) continue;

    for (const range of ranges) {
      const current = occurrence === findHighlight.currentOccurrence;
      occurrence += 1;

      if (unit.kind === 'code') {
        const key = unit.nodePath.join('.');
        const list = codeHits.get(key) ?? [];
        list.push({ start: range.start, end: range.end, current });
        codeHits.set(key, list);
        continue;
      }

      for (const part of unit.parts ?? []) {
        if (part.kind !== 'text') continue;
        if (range.end <= part.start || range.start >= part.end) continue;
        const localStart = Math.max(0, range.start - part.start);
        const localEnd = Math.min(part.end - part.start, range.end - part.start);
        if (localEnd <= localStart) continue;
        const key = part.nodePath.join('.');
        const list = textHits.get(key) ?? [];
        list.push({ start: localStart, end: localEnd, current });
        textHits.set(key, list);
      }
    }
  }

  return textHits.size === 0 && codeHits.size === 0 ? null : { textHits, codeHits };
}

function renderTextWithHits(text: string, hits: readonly FindHitRange[] | undefined): ReactNode {
  if (hits === undefined || hits.length === 0) return text;
  const points = Array.from(text);
  const parts: ReactNode[] = [];
  let cursor = 0;

  for (const [index, hit] of hits.entries()) {
    const start = Math.max(cursor, Math.min(hit.start, points.length));
    const end = Math.max(start, Math.min(hit.end, points.length));
    if (start > cursor) {
      parts.push(points.slice(cursor, start).join(''));
    }
    if (end > start) {
      parts.push(
        <span
          key={`hit-${index}-${start}`}
          className={hit.current ? 'nf-find-hit nf-find-hit-current' : 'nf-find-hit'}
          data-find-current={hit.current ? 'true' : undefined}
        >
          {points.slice(start, end).join('')}
        </span>,
      );
    }
    cursor = end;
  }

  if (cursor < points.length) {
    parts.push(points.slice(cursor).join(''));
  }
  return parts.length === 1 ? parts[0] : parts;
}

function renderTextNode(
  node: ContentNode,
  pathKey: string,
  context: RenderContext,
  key: string,
): ReactNode {
  const text = node.text ?? '';
  const hits = context.findHits?.textHits.get(pathKey);
  let content: ReactNode = renderTextWithHits(text, hits);

  const marks = node.marks ?? [];
  const anchorIds: string[] = [];

  for (const mark of marks) {
    if (mark.type === 'anchor') {
      anchorIds.push(...markAnchorIds(mark));
      continue;
    }
    if (mark.type === 'code') {
      content = <code>{content}</code>;
    } else if (mark.type === 'strong' || mark.type === 'bold') {
      content = <strong>{content}</strong>;
    } else if (mark.type === 'em' || mark.type === 'italic') {
      content = <em>{content}</em>;
    } else if (mark.type === 'strike') {
      content = <s>{content}</s>;
    } else if (mark.type === 'underline') {
      content = <u>{content}</u>;
    } else if (mark.type === 'link' && isRecord(mark.attrs)) {
      const href = stringAttr(mark.attrs, 'href');
      if (href.length > 0 && isSafeHref(href)) {
        content = (
          <a href={href} rel="noopener noreferrer">
            {content}
          </a>
        );
      } else {
        content = <span title={href.length > 0 ? href : undefined}>{content}</span>;
      }
    } else if (mark.type === 'highlight') {
      const tone = normalizeHighlightTone(isRecord(mark.attrs) ? mark.attrs['tone'] : undefined);
      content = (
        <mark className="nf-highlight" data-highlight-tone={tone}>
          {content}
        </mark>
      );
    }
  }

  const uniqueAnchorIds = normalizeAnchorIds(anchorIds);
  if (uniqueAnchorIds.length > 0) {
    const selected =
      context.selectedAnchorId !== null && uniqueAnchorIds.includes(context.selectedAnchorId);
    content = (
      <span
        className="nf-anchor-mark"
        data-anchor-mark="true"
        data-anchor-ids={uniqueAnchorIds.join(',')}
        data-anchor-selected={selected ? 'true' : undefined}
      >
        {content}
      </span>
    );
  }

  return <span key={key} style={{ display: 'contents' }}>{content}</span>;
}

function renderInlineText(
  node: ContentNode,
  pathKey: string,
  context: RenderContext,
  key: string,
): ReactNode {
  // Avoid wrapping plain unmarked text without hits in an extra span.
  if (
    (node.marks === undefined || node.marks.length === 0) &&
    context.findHits?.textHits.get(pathKey) === undefined
  ) {
    return node.text ?? '';
  }
  const rendered = renderTextNode(node, pathKey, context, key);
  // If single React element, return directly; if fragment/array, wrap with key.
  return rendered;
}

function renderFormula(
  node: ContentNode,
  block: boolean,
  context: RenderContext,
  key: string,
): ReactNode {
  const latex = stringAttr(node.attrs, 'latex');
  const anchorIds = anchorIdsOf(node.attrs);
  const selected =
    context.selectedAnchorId !== null && anchorIds.includes(context.selectedAnchorId);
  const html = renderKatexToHtml(latex, block);
  const className = `tiptap-mathematics-render nf-formula-node${
    anchorIds.length > 0 ? ' nf-formula-anchor' : ''
  }`;
  const Tag = block ? 'div' : 'span';

  return (
    <Tag
      key={key}
      className={className}
      data-type={block ? 'block-math' : 'inline-math'}
      data-anchor-kind="formula"
      data-latex={latex}
      data-anchor-ids={anchorIds.length > 0 ? anchorIds.join(',') : undefined}
      data-anchor-selected={selected ? 'true' : undefined}
    >
      {html !== null ? (
        <span className="nf-formula-render" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <span className="nf-formula-render">{latex}</span>
      )}
    </Tag>
  );
}

function renderCodeLineWithHits(
  line: string,
  lineStartCp: number,
  language: string,
  hits: readonly FindHitRange[],
): string {
  const linePoints = Array.from(line);
  const lineEndCp = lineStartCp + linePoints.length;
  const overlapping = hits.filter((hit) => hit.end > lineStartCp && hit.start < lineEndCp);
  if (overlapping.length === 0) {
    return highlightCodeLineHtml(line, language, []);
  }

  let html = '';
  let cursor = 0;
  for (const hit of overlapping) {
    const localStart = Math.max(cursor, hit.start - lineStartCp);
    const localEnd = Math.min(linePoints.length, hit.end - lineStartCp);
    if (localStart > cursor) {
      const before = linePoints.slice(cursor, localStart).join('');
      html += highlightCodeLineHtml(before, language, []);
    }
    if (localEnd > localStart) {
      const matched = linePoints.slice(localStart, localEnd).join('');
      const hitClass = hit.current ? 'nf-find-hit nf-find-hit-current' : 'nf-find-hit';
      const currentAttr = hit.current ? ' data-find-current="true"' : '';
      html += `<span class="${hitClass}"${currentAttr}>${escapeHtml(matched)}</span>`;
    }
    cursor = localEnd;
  }
  if (cursor < linePoints.length) {
    html += highlightCodeLineHtml(linePoints.slice(cursor).join(''), language, []);
  }
  return html;
}

function renderCodeBlock(
  node: ContentNode,
  pathKey: string,
  context: RenderContext,
  key: string,
): ReactNode {
  const rawLanguage = node.attrs?.['language'];
  const label = codeLanguageLabel(rawLanguage);
  const language = normalizeCodeLanguage(typeof rawLanguage === 'string' ? rawLanguage : null);
  const anchorIds = anchorIdsOf(node.attrs);
  const selected =
    context.selectedAnchorId !== null && anchorIds.includes(context.selectedAnchorId);
  const text = codeBlockText(node);
  const lines = text.split('\n');
  const hits = context.findHits?.codeHits.get(pathKey) ?? [];

  let offsetCp = 0;
  const lineHtmls: string[] = [];
  for (const line of lines) {
    lineHtmls.push(renderCodeLineWithHits(line, offsetCp, language, hits));
    offsetCp += Array.from(line).length + 1;
  }
  const codeHtml = lineHtmls.join('\n');

  return (
    <div
      key={key}
      className="nf-code-block"
      data-nf-path={pathKey}
      data-code-block="true"
      data-code-language={label ?? 'plaintext'}
      data-code-state="idle"
    >
      <div className="nf-code-actions" data-code-chrome="true">
        <span className="nf-code-label" data-code-label="true" hidden={label === null}>
          {label ?? ''}
        </span>
      </div>
      <pre
        className="nf-code-pre"
        data-anchor-kind="code"
        data-anchor-ids={anchorIds.length > 0 ? anchorIds.join(',') : undefined}
        data-anchor-selected={selected ? 'true' : undefined}
      >
        <code
          className="nf-code-content"
          spellCheck={false}
          dangerouslySetInnerHTML={{ __html: codeHtml }}
        />
      </pre>
    </div>
  );
}

function imageAnchorSelectorOf(value: unknown): ImageAnchorSelector | null {
  const validation = validateAnchorSelector(value, 'image');
  if (validation.selector === null || validation.selector.kind !== 'image') return null;
  if (validation.issues.length > 0) return null;
  return validation.selector as ImageAnchorSelector;
}

function deriveImageAnchors(
  node: ContentNode,
  crop: NormalizedRect,
  context: RenderContext,
): StaticImageAnchorMarker[] {
  if (context.imageAnchors !== undefined) return [...context.imageAnchors];
  if (context.anchors === undefined || context.anchors.length === 0) return [];
  const ids = anchorIdsOf(node.attrs);
  if (ids.length === 0) return [];

  const byId = new Map<string, Anchor>();
  for (const anchor of context.anchors) {
    if (anchor.kind === 'image') byId.set(anchor.id, anchor);
  }

  const ordered: Anchor[] = [];
  for (const id of ids) {
    const anchor = byId.get(id);
    if (anchor !== undefined) ordered.push(anchor);
  }
  ordered.sort((left, right) => {
    const timeOrder = (left.createdAt ?? '').localeCompare(right.createdAt ?? '');
    return timeOrder !== 0 ? timeOrder : left.id.localeCompare(right.id);
  });

  const markers: StaticImageAnchorMarker[] = [];
  for (const anchor of ordered) {
    const branchCount = context.branchCounts?.[anchor.id] ?? 1;
    if (branchCount === 0) continue;
    const selector = imageAnchorSelectorOf(anchor.selector);
    if (selector === null) continue;
    const display = displayRectForAnchor(selector.rect, selector.crop ?? crop);
    if (display === null) continue;
    const selectorLabel = typeof selector.label === 'string' ? selector.label : '';
    markers.push({
      anchorId: anchor.id,
      number: markers.length + 1,
      point: selector.point === true,
      display,
      label: (anchor.quote ?? '').trim() || selectorLabel.trim() || 'Image',
      branchCount,
      selected: context.selectedAnchorId === anchor.id,
    });
  }
  return markers;
}

function renderImage(node: ContentNode, context: RenderContext, key: string): ReactNode {
  const attrs = node.attrs;
  const assetId = stringAttr(attrs, 'assetId');
  const alt = stringAttr(attrs, 'alt');
  const width = dimensionAttr(attrs, 'width');
  const height = dimensionAttr(attrs, 'height');
  const unavailable = stringAttr(attrs, 'unavailable');
  const clipboardAssetId = stringAttr(attrs, 'clipboardAssetId');
  const integrity =
    assetId.length > 0 ? context.assetAvailability?.[assetId] : undefined;
  const assetMissingInMap =
    context.assets !== undefined && assetId.length > 0 && context.assets[assetId] === undefined;
  const missing =
    attrs?.['missing'] === true ||
    assetId.length === 0 ||
    integrity !== undefined ||
    assetMissingInMap;

  if (missing) {
    const label =
      alt.length > 0
        ? alt
        : assetId.length > 0
          ? `asset ${assetId.slice(0, 8)}…`
          : clipboardAssetId.length > 0
            ? `asset ${clipboardAssetId.slice(0, 8)}…`
            : 'no asset';
    const reason =
      clipboardAssetId.length > 0
        ? 'Copying image…'
        : assetId.length === 0
          ? unavailable === 'cross-document-copy'
            ? 'Image not copied'
            : 'Unsupported image source'
          : integrity === 'asset-changed'
            ? 'Image asset changed'
            : 'Image not found';
    const hint =
      clipboardAssetId.length > 0
        ? 'The image bytes are being copied into this document.'
        : assetId.length === 0
          ? unavailable === 'cross-document-copy'
            ? 'The source document is not open. Copy the image again from the source document; the alt text is kept.'
            : 'Legacy image sources are not loaded; the alt text is kept.'
          : 'The asset stays referenced so the branch, anchor, and alt text are kept.';

    return (
      <div
        key={key}
        className="nf-image-node nf-image-node-missing"
        data-image-node={assetId || clipboardAssetId || 'no-asset'}
        data-image-asset={assetId || undefined}
        data-image-missing="true"
        data-image-integrity={integrity ?? (assetId.length === 0 ? 'unsupported' : undefined)}
        data-image-unavailable={unavailable || undefined}
        data-image-copy={clipboardAssetId || undefined}
        data-image-alt={alt}
      >
        <div className="nf-image-missing" role="img" aria-label={`${reason}: ${label}`}>
          <ImageOff size={20} strokeWidth={1.5} aria-hidden="true" />
          <span className="nf-image-missing-title">{reason}</span>
          <span className="nf-image-missing-name">{label}</span>
          <span className="nf-image-missing-hint">{hint}</span>
        </div>
      </div>
    );
  }

  const crop = cropFromImageAttrs(attrs);
  const scale = scaleFromImageAttrs(attrs);
  const imageAlign = alignFromImageAttrs(attrs);
  const isFullCrop =
    crop.x <= 0.001 && crop.y <= 0.001 && crop.width >= 0.999 && crop.height >= 0.999;
  const croppedAspect =
    !isFullCrop && width !== undefined && height !== undefined
      ? (width * crop.width) / (height * crop.height)
      : undefined;
  const src = assetUrlFor(assetId);
  const markers = deriveImageAnchors(node, crop, context);

  return (
    <div
      key={key}
      className="nf-image-node"
      data-image-node={assetId}
      data-image-asset={assetId}
      data-image-integrity={integrity}
      data-image-alt={alt}
      data-image-align={imageAlign === 'center' ? 'center' : undefined}
    >
      <div
        className="nf-image-frame"
        data-image-frame={assetId}
        data-image-scale={scale !== 1 ? String(scale) : undefined}
        data-image-upscaled={scale > 1 ? 'true' : undefined}
        style={
          scale !== 1
            ? {
                width:
                  width !== undefined
                    ? `calc(min(${width}px, var(--nf-image-base-width)) * ${scale})`
                    : `calc(var(--nf-image-base-width) * ${scale})`,
              }
            : undefined
        }
      >
        {!isFullCrop ? (
          <div
            className="nf-image-crop-box"
            data-image-cropped="true"
            style={croppedAspect === undefined ? undefined : { aspectRatio: `${croppedAspect}` }}
          >
            <img
              className="nf-image-el"
              src={src}
              alt={alt}
              data-asset-id={assetId}
              draggable={false}
              style={{
                left: `${(-crop.x / crop.width) * 100}%`,
                top: `${(-crop.y / crop.height) * 100}%`,
                width: `${(1 / crop.width) * 100}%`,
                height: `${(1 / crop.height) * 100}%`,
              }}
            />
          </div>
        ) : (
          <img
            className="nf-image-el"
            src={src}
            alt={alt}
            data-asset-id={assetId}
            width={width}
            height={height}
            draggable={false}
          />
        )}
        {markers.length > 0 ? (
          <div className="nf-image-regions" data-image-region-layer={assetId}>
            {markers.map((marker) => (
              <div
                key={marker.anchorId}
                className={`nf-image-region${marker.point ? ' nf-image-region-point' : ''}`}
                data-image-region-anchor={marker.anchorId}
                data-image-anchor-kind={marker.point ? 'point' : 'region'}
                data-image-anchor-number={marker.number}
                data-anchor-ids={marker.anchorId}
                data-anchor-selected={marker.selected ? 'true' : undefined}
                style={{
                  left: `${marker.display.x * 100}%`,
                  top: `${marker.display.y * 100}%`,
                  width: `${marker.display.width * 100}%`,
                  height: `${marker.display.height * 100}%`,
                }}
              >
                {marker.point ? null : (
                  <span
                    className="nf-image-region-outline"
                    data-image-region-outline={marker.anchorId}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      context.onActivateAnchor?.(marker.anchorId);
                    }}
                  />
                )}
                <button
                  type="button"
                  className="nf-image-region-marker"
                  data-image-region-marker={marker.anchorId}
                  data-image-anchor-kind={marker.point ? 'point' : 'region'}
                  aria-label={`Image ${imageAnchorKindLabel(marker.point)} ${marker.number}: “${marker.label}”, ${marker.branchCount} ${
                    marker.branchCount === 1 ? 'branch' : 'branches'
                  }`}
                  title={`Image ${imageAnchorKindLabel(marker.point)} ${marker.number}: “${marker.label}” · ${marker.branchCount} ${
                    marker.branchCount === 1 ? 'branch' : 'branches'
                  }`}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    context.onActivateAnchor?.(marker.anchorId);
                  }}
                >
                  <span className="nf-image-region-number" aria-hidden="true">
                    {marker.number}
                  </span>
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function renderTableCell(
  cell: ContentNode,
  path: readonly number[],
  context: RenderContext,
  key: string,
): ReactNode {
  const Tag = cell.type === 'tableHeader' ? 'th' : 'td';
  const colspan = numberAttr(cell.attrs, 'colspan');
  const rowspan = numberAttr(cell.attrs, 'rowspan');
  const rawAlign = cell.attrs?.['align'] ?? cell.attrs?.['textAlign'];
  const align =
    rawAlign === 'left' || rawAlign === 'center' || rawAlign === 'right' || rawAlign === 'justify'
      ? rawAlign
      : undefined;
  const style: CSSProperties | undefined = align !== undefined ? { textAlign: align } : undefined;

  return (
    <Tag
      key={key}
      data-nf-path={path.join('.')}
      colSpan={colspan !== undefined && colspan > 1 ? colspan : undefined}
      rowSpan={rowspan !== undefined && rowspan > 1 ? rowspan : undefined}
      style={style}
    >
      {renderNodes(cell.children ?? [], path, context)}
    </Tag>
  );
}

function renderTable(
  node: ContentNode,
  path: readonly number[],
  context: RenderContext,
  key: string,
): ReactNode {
  const rows = node.children ?? [];
  return (
    <div key={key} className="nf-table-scroll">
      <table>
        <tbody>
          {rows.map((row, rowIndex) => {
            const rowPath = [...path, rowIndex];
            const cells = row.children ?? [];
            return (
              <tr key={`row-${rowIndex}`}>
                {cells.map((cell, cellIndex) =>
                  renderTableCell(cell, [...rowPath, cellIndex], context, `cell-${rowIndex}-${cellIndex}`),
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function renderNode(
  node: ContentNode,
  path: readonly number[],
  context: RenderContext,
  key: string,
): ReactNode {
  const pathKey = path.join('.');

  switch (node.type) {
    case 'text':
      return renderInlineText(node, pathKey, context, key);
    case 'hardBreak':
      return <br key={key} />;
    case 'horizontalRule':
      return <hr key={key} />;
    case 'paragraph': {
      const children = renderNodes(node.children ?? [], path, context);
      return (
        <p key={key} data-nf-path={pathKey}>
          {children.length === 0 ? <br className="ProseMirror-trailingBreak" /> : children}
        </p>
      );
    }
    case 'heading': {
      const level = numberAttr(node.attrs, 'level') ?? 1;
      const Tag = level <= 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
      const children = renderNodes(node.children ?? [], path, context);
      return (
        <Tag key={key} data-nf-path={pathKey}>
          {children.length === 0 ? <br className="ProseMirror-trailingBreak" /> : children}
        </Tag>
      );
    }
    case 'bulletList':
      return <ul key={key}>{renderNodes(node.children ?? [], path, context)}</ul>;
    case 'orderedList': {
      const start = numberAttr(node.attrs, 'start');
      const rawType = typeof node.attrs?.['type'] === 'string' ? node.attrs['type'] : undefined;
      const listType =
        rawType === 'a' || rawType === 'A' || rawType === 'i' || rawType === 'I'
          ? rawType
          : undefined;
      return (
        <ol
          key={key}
          start={start !== undefined && start !== 1 ? start : undefined}
          type={listType}
        >
          {renderNodes(node.children ?? [], path, context)}
        </ol>
      );
    }
    case 'listItem':
      return (
        <li key={key} data-nf-path={pathKey}>
          {renderNodes(node.children ?? [], path, context)}
        </li>
      );
    case 'blockquote':
      return (
        <blockquote key={key} data-nf-path={pathKey}>
          {renderNodes(node.children ?? [], path, context)}
        </blockquote>
      );
    case 'inlineMath':
      return renderFormula(node, false, context, key);
    case 'mathBlock':
    case 'blockMath':
      return renderFormula(node, true, context, key);
    case 'codeBlock':
      return renderCodeBlock(node, pathKey, context, key);
    case 'table':
      return renderTable(node, path, context, key);
    case 'image':
      return renderImage(node, context, key);
    default:
      if (node.children !== undefined) {
        return (
          <div key={key} data-unknown-node={node.type}>
            {renderNodes(node.children, path, context)}
          </div>
        );
      }
      return null;
  }
}

function renderNodes(
  nodes: readonly ContentNode[],
  parentPath: readonly number[],
  context: RenderContext,
): ReactNode[] {
  return nodes.map((child, index) => {
    const path = [...parentPath, index];
    return renderNode(child, path, context, `n-${path.join('-')}`);
  });
}

export const StaticBlockContent = memo(function StaticBlockContent({
  content,
  blockId = 'static',
  className,
  assets,
  assetAvailability,
  anchors,
  imageAnchors,
  branchCounts,
  selectedAnchorId = null,
  findHighlight,
  onActivateAnchor,
}: StaticBlockContentProps) {
  const findHits = useMemo(
    () => buildFindHighlightMap(content, blockId, findHighlight),
    [content, blockId, findHighlight],
  );

  const context: RenderContext = {
    blockId,
    assets,
    assetAvailability,
    anchors,
    imageAnchors,
    branchCounts,
    selectedAnchorId,
    findHits,
    onActivateAnchor,
  };

  const rootClassName = className ? `nf-block-prose ${className}` : 'nf-block-prose';
  const children = content.children ?? [];

  return (
    <div className={rootClassName}>
      {children.length > 0 ? (
        renderNodes(children, [], context)
      ) : (
        <p data-nf-path="0">
          <br className="ProseMirror-trailingBreak" />
        </p>
      )}
    </div>
  );
});
