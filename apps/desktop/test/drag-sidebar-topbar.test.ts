import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDocument, executeCommand } from '@noteforest/core';
import {
  computeDragScrollVelocity,
  dragGhostLabel,
  resolveBlockDropMode,
} from '../src/renderer/src/lib/drag-scroll';
import { canDropBesideBlock } from '../src/renderer/src/lib/reorder';

describe('block drag auto-scroll and ghost label', () => {
  const viewport = { left: 100, top: 50, right: 900, bottom: 650 };

  it('returns zero velocity inside the safe middle of the scroll viewport', () => {
    expect(computeDragScrollVelocity({ x: 500, y: 350 }, viewport)).toEqual({ dx: 0, dy: 0 });
    expect(computeDragScrollVelocity({ x: 200, y: 150 }, viewport)).toEqual({ dx: 0, dy: 0 });
  });

  it('scrolls in all four directions when approaching or crossing viewport edges', () => {
    const nearTop = computeDragScrollVelocity({ x: 500, y: 60 }, viewport);
    expect(nearTop.dx).toBe(0);
    expect(nearTop.dy).toBeLessThan(0);

    const pastTop = computeDragScrollVelocity({ x: 500, y: 10 }, viewport);
    expect(pastTop.dy).toBe(-20);

    const nearBottom = computeDragScrollVelocity({ x: 500, y: 640 }, viewport);
    expect(nearBottom.dy).toBeGreaterThan(0);

    const pastRight = computeDragScrollVelocity({ x: 940, y: 350 }, viewport);
    expect(pastRight.dx).toBe(20);
    expect(pastRight.dy).toBe(0);

    const topLeftCorner = computeDragScrollVelocity({ x: 90, y: 40 }, viewport);
    expect(topLeftCorner).toEqual({ dx: -20, dy: -20 });
  });

  it('builds concise drag ghost labels and branch badges', () => {
    expect(dragGhostLabel('', 0)).toEqual({ title: 'Empty block', badge: null });
    expect(dragGhostLabel('\n   Forward Chaining:\n  - detail', 1)).toEqual({
      title: 'Forward Chaining:',
      badge: '+1 branch',
    });
    const long = dragGhostLabel('A very long block heading that exceeds forty two characters cleanly', 4);
    expect(long.title.endsWith('…')).toBe(true);
    expect(long.title.length).toBeLessThanOrEqual(42);
    expect(long.badge).toBe('+4 branches');
  });

  it('resolves before, after, and child drop zones directly on a card', () => {
    const card = { left: 100, top: 100, right: 300, bottom: 200 };
    const both = { canDropBeside: true, canReparent: true };
    expect(resolveBlockDropMode(card, { x: 150, y: 120 }, both)).toBe('before');
    expect(resolveBlockDropMode(card, { x: 150, y: 180 }, both)).toBe('after');
    expect(resolveBlockDropMode(card, { x: 280, y: 150 }, both)).toBe('child');
  });

  it('allows direct cross-parent before/after drop in one step while rejecting illegal moves', () => {
    let doc = createDocument({ title: 'Test' });
    const chapterId = doc.chapters[0]!.id;
    doc = executeCommand(doc, {
      type: 'block.create',
      blockId: 'root-1',
      placement: { kind: 'top-level', chapterId },
    }).document!;
    const root1 = 'root-1';
    doc = executeCommand(doc, {
      type: 'block.create',
      blockId: 'root-2',
      placement: { kind: 'top-level', chapterId },
    }).document!;
    doc = executeCommand(doc, {
      type: 'block.create',
      blockId: 'child-a',
      placement: { kind: 'child', parentBlockId: root1 },
    }).document!;
    doc = executeCommand(doc, {
      type: 'block.create',
      blockId: 'child-b',
      placement: { kind: 'child', parentBlockId: root1 },
    }).document!;

    // Moving `root-2` directly before `child-b` (cross-parent reparent + exact index in 1 step).
    expect(canDropBesideBlock(doc, 'root-2', 'child-b')).toBe(true);
    // Cannot drop a parent next to its own child (would create a cycle).
    expect(canDropBesideBlock(doc, root1, 'child-a')).toBe(false);

    const moved = executeCommand(doc, {
      type: 'block.move',
      blockId: 'root-2',
      to: { kind: 'sibling', siblingBlockId: 'child-b', after: false },
    });
    expect(moved.ok).toBe(true);
    const orderedChildren = Object.values(moved.document!.branches)
      .filter((b) => b.role === 'primary' && b.source.blockId === root1)
      .sort((a, b) => a.order.localeCompare(b.order))
      .map((b) => b.targetBlockId);
    expect(orderedChildren).toEqual(['child-a', 'root-2', 'child-b']);
  });
});

describe('sidebar hover-expand and canvas format bar CSS contracts', () => {
  it('widens the open sidebar on hover/focus without resizing while dragging the separator', () => {
    const css = readFileSync(resolve(__dirname, '../src/renderer/src/styles/shell.css'), 'utf8');
    expect(css).toContain('.nf-sidebar:is(:hover, :focus-within)');
    expect(css).toContain('data-resizing-sidebar="true"');
    expect(css).toContain('.nf-header-format');
    expect(css).toContain('.nf-header-swatch-dot[data-highlight-tone="green"]');

    const settingsCss = readFileSync(
      resolve(__dirname, '../src/renderer/src/styles/settings.css'),
      'utf8',
    );
    expect(settingsCss).toContain('::-webkit-scrollbar-thumb:hover');
    expect(settingsCss).toContain('::-webkit-scrollbar-thumb:active');
    expect(settingsCss).toContain('border: 2px solid transparent;');
    expect(settingsCss).toContain('border: 1px solid transparent;');
  });
});
