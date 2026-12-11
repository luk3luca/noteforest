import { describe, expect, it } from 'vitest';
import { computeMountedTopLevelIds } from '../src/renderer/src/editor/ContinuousTreeView';

describe('ContinuousTreeView top-level virtualization', () => {
  it('accounts for CSS zoom scale and rowGap so visible blocks at 90% zoom never disappear', () => {
    // 30 tall top-level subtrees (1,000 px unscaled each) with 16 px rowGap at 90% zoom.
    // Total scaled offset before block 25 = 25 * (1000 + 16) * 0.9 = 22,860 px.
    // Without scaling, offset would erroneously be 25,000 px (+2,140 px drift,
    // exceeding the 1,200 px overscan and unmounting visible blocks).
    const topLevelIds = Array.from({ length: 30 }, (_, i) => `b${i}`);
    const heights = new Map(topLevelIds.map((id) => [id, 1000]));

    const mounted = computeMountedTopLevelIds({
      topLevelIds,
      heights,
      viewport: {
        scrollTop: 22_500,
        viewportHeight: 900,
        chapterTop: 0,
        scale: 0.9,
        rowGap: 16,
      },
      overscanPx: 1200,
    });

    // Blocks 24, 25, 26 are right in the viewport around 22,500..23,400 px.
    expect(mounted.has('b24')).toBe(true);
    expect(mounted.has('b25')).toBe(true);
    expect(mounted.has('b26')).toBe(true);
    // Distant blocks at the top stay unmounted.
    expect(mounted.has('b0')).toBe(false);
    expect(mounted.has('b10')).toBe(false);
  });

  it('always mounts forced blocks regardless of scroll position', () => {
    const topLevelIds = ['b0', 'b1', 'b2'];
    const heights = new Map([
      ['b0', 5000],
      ['b1', 5000],
      ['b2', 5000],
    ]);
    const mounted = computeMountedTopLevelIds({
      topLevelIds,
      heights,
      viewport: {
        scrollTop: 0,
        viewportHeight: 800,
        chapterTop: 0,
        scale: 1,
        rowGap: 14,
      },
      forcedIds: new Set(['b2']),
    });
    expect(mounted.has('b0')).toBe(true);
    expect(mounted.has('b2')).toBe(true);
  });
});
