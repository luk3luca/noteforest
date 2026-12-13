import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateDocument, type Document } from '@noteforest/core';
import { writeDocumentPackageCopy } from '@noteforest/core/node';
import { buildChapterDocument } from '../src/main/document-ops';

function sampleDocument(): Document {
  return {
    schemaVersion: 2,
    id: 'doc-source',
    title: 'Big Course',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    chapters: [
      { id: 'ch-1', title: 'Part One', topLevelBlockIds: ['b-1'] },
      { id: 'ch-2', title: 'Part Two', topLevelBlockIds: ['b-3'] },
    ],
    blocks: {
      'b-1': {
        id: 'b-1',
        content: {
          type: 'doc',
          children: [
            { type: 'paragraph', children: [{ type: 'text', text: 'Intro' }] },
            { type: 'image', attrs: { assetId: 'a-1', alt: 'Fig 1' } },
          ],
        },
        collapsed: false,
      },
      'b-2': {
        id: 'b-2',
        content: {
          type: 'doc',
          children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Child' }] }],
        },
        collapsed: false,
      },
      'b-3': {
        id: 'b-3',
        content: {
          type: 'doc',
          children: [{ type: 'image', attrs: { assetId: 'a-2', alt: 'Fig 2' } }],
        },
        collapsed: false,
      },
    },
    branches: {
      'br-1': {
        id: 'br-1',
        role: 'primary',
        source: { blockId: 'b-1' },
        targetBlockId: 'b-2',
        order: 'a0',
      },
      'br-ref': {
        id: 'br-ref',
        role: 'reference',
        source: { blockId: 'b-2' },
        targetBlockId: 'b-3',
        order: 'a1',
      },
    },
    anchors: {
      'an-1': {
        id: 'an-1',
        kind: 'text',
        blockId: 'b-1',
        selector: { kind: 'text', exact: 'Intro' },
        quote: 'Intro',
      },
      'an-2': {
        id: 'an-2',
        kind: 'text',
        blockId: 'b-3',
        selector: { kind: 'text', exact: 'Other' },
        quote: 'Other',
      },
    },
    assets: {
      'a-1': { id: 'a-1', path: 'assets/fig1.png', mime: 'image/png', bytes: 4, sha256: '1'.repeat(64) },
      'a-2': { id: 'a-2', path: 'assets/fig2.png', mime: 'image/png', bytes: 4, sha256: '2'.repeat(64) },
    },
  };
}

describe('extract chapter to new note', () => {
  it('builds a valid standalone document containing only the chapter, its blocks, anchors, and referenced assets', () => {
    const source = sampleDocument();
    const extracted = buildChapterDocument(source, 'ch-1');
    expect(extracted).not.toBeNull();
    expect(extracted!.id).not.toBe(source.id);
    expect(extracted!.title).toBe('Part One');
    expect(extracted!.chapters).toHaveLength(1);
    expect(Object.keys(extracted!.blocks).sort()).toEqual(['b-1', 'b-2']);
    expect(Object.keys(extracted!.branches)).toEqual(['br-1']);
    expect(Object.keys(extracted!.anchors)).toEqual(['an-1']);
    expect(Object.keys(extracted!.assets)).toEqual(['a-1']);

    expect(buildChapterDocument(source, 'nonexistent')).toBeNull();
  });

  it('copies only referenced asset files when onlyReferencedAssets is true', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nf-extract-ch-'));
    try {
      const sourcePkg = path.join(tmp, 'source.noteforest');
      const targetPkg = path.join(tmp, 'part-one.noteforest');
      await fs.mkdir(path.join(sourcePkg, 'assets'), { recursive: true });
      await fs.writeFile(path.join(sourcePkg, 'assets', 'fig1.png'), Buffer.from([1, 2, 3, 4]));
      await fs.writeFile(path.join(sourcePkg, 'assets', 'fig2.png'), Buffer.from([5, 6, 7, 8]));

      const extracted = buildChapterDocument(sampleDocument(), 'ch-1')!;
      expect(validateDocument(extracted).errors).toEqual([]);
      const result = await writeDocumentPackageCopy({
        sourcePackagePath: sourcePkg,
        targetPackagePath: targetPkg,
        document: extracted,
        onlyReferencedAssets: true,
      });
      expect(result).toMatchObject({ ok: true });
      const copiedFiles = await fs.readdir(path.join(targetPkg, 'assets'));
      expect(copiedFiles).toEqual(['fig1.png']);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
