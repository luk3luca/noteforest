/**
 * Test/demo seed documents. Guarded by `NOTEFOREST_ALLOW_SEED` so normal
 * launches can never create data behind the user's back.
 *
 * The builders below produce canonical documents in memory (demo, stress, and
 * mixed realistic shapes); `seedDocument` writes one into the active library
 * and returns its opened snapshot plus a fresh scan.
 */

import { promises as fs } from 'node:fs';
import {
  createDocument as createCoreDocument,
  orderKeysAfter,
  validateDocument,
  type Branch,
  type ContentBlock,
  type ContentNode,
  type Document,
} from '@noteforest/core';
import {
  assetsDirPath,
  createUniquePackageDir,
  documentJsonPath,
  writeFileAtomic,
} from '@noteforest/core/node';
import type {
  LibraryView,
  OpenDocumentSnapshot,
} from '../shared/api.js';
import { activeLibraryPath, pathIsDirectory } from './library-roots-runtime.js';
import { openStore, scanLibraryAfterChange } from './library.js';

function seedAllowed(): boolean {
  return process.env['NOTEFOREST_ALLOW_SEED'] === '1' || process.env['NOTEFOREST_E2E'] === '1';
}

function text(value: string): ContentNode {
  return { type: 'text', text: value };
}

function paragraph(value: string): ContentNode {
  return { type: 'paragraph', children: [text(value)] };
}

function heading(level: number, value: string): ContentNode {
  return { type: 'heading', attrs: { level }, children: [text(value)] };
}

function contentOf(...children: ContentNode[]): ContentNode {
  return { type: 'doc', children };
}

function block(content: ContentNode): ContentBlock {
  return { id: crypto.randomUUID(), content };
}

function branch(sourceBlockId: string, targetBlockId: string, order: string): Branch {
  return {
    id: crypto.randomUUID(),
    source: { blockId: sourceBlockId },
    targetBlockId,
    role: 'primary',
    order,
  };
}

async function writeSeedDocument(title: string, document: Document): Promise<string> {
  const directory = await activeLibraryPath();
  if (directory === null || directory.length === 0) {
    throw new Error('No library is open.');
  }
  if (!(await pathIsDirectory(directory))) {
    throw new Error('The library isn’t there any more.');
  }
  const report = validateDocument(document);
  if (!report.ok) {
    throw new Error(`seed document is invalid: ${report.errors.map((issue) => issue.message).join('; ')}`);
  }
  const packagePath = await createUniquePackageDir(directory, title);
  await fs.mkdir(assetsDirPath(packagePath), { recursive: true });
  await writeFileAtomic(documentJsonPath(packagePath), JSON.stringify(document, null, 2));
  return packagePath;
}

function demoDocument(): Document {
  const document = createCoreDocument({ title: 'Linear algebra', chapterTitle: 'Chapter 1 · Eigenvalues' });
  const chapter = document.chapters[0];
  if (chapter === undefined) throw new Error('missing seed chapter');
  const add = (content: ContentNode, id = crypto.randomUUID()): ContentBlock => {
    const item: ContentBlock = { id, content };
    document.blocks[id] = item;
    return item;
  };
  const A = add(contentOf(heading(2, 'Eigenvalues'), paragraph('A scalar λ is an eigenvalue of A if there is a nonzero vector v with Av = λv.')));
  const B = add(contentOf(heading(3, 'Eigenvector'), paragraph('A nonzero vector v that satisfies Av = λv for some λ.')));
  const C = add(contentOf(paragraph('Spectrum'), paragraph('The set of all eigenvalues of A, written σ(A).')));
  const D = add(contentOf(paragraph('Characteristic polynomial'), paragraph('Eigenvalues are the roots of det(A − λI) = 0.')));
  const E = add(contentOf(heading(2, 'Worked example'), paragraph('Take the symmetric matrix below. Its eigenvalues are 1 and 3.')));
  const F = add(
    contentOf(
      paragraph('Trace and determinant'),
      {
        type: 'bulletList',
        children: [
          { type: 'listItem', children: [paragraph('trace(A) = λ₁ + λ₂')] },
          { type: 'listItem', children: [paragraph('det(A) = λ₁ · λ₂')] },
        ],
      },
    ),
  );
  const G = add(
    contentOf(
      {
        type: 'codeBlock',
        attrs: { language: 'text' },
        children: [text('A = [[2, 1],\n     [1, 2]]')],
      },
      {
        type: 'table',
        children: [
          {
            type: 'tableRow',
            children: [
              { type: 'tableHeader', children: [paragraph('λ')] },
              { type: 'tableHeader', children: [paragraph('eigenvector')] },
            ],
          },
          {
            type: 'tableRow',
            children: [
              { type: 'tableCell', children: [paragraph('1')] },
              { type: 'tableCell', children: [paragraph('(1, −1)')] },
            ],
          },
        ],
      },
    ),
  );
  chapter.topLevelBlockIds.push(A.id, E.id, F.id, G.id);
  const addBranch = (source: string, target: string, order: string): void => {
    const record = branch(source, target, order);
    document.branches[record.id] = record;
  };
  addBranch(A.id, B.id, 'm');
  addBranch(A.id, C.id, 't');
  addBranch(B.id, D.id, 'm');
  document.updatedAt = new Date().toISOString();
  return document;
}

/**
 * Give one paragraph the text anchor mark. The quote is the first word of the
 * first paragraph, which stays unique inside the generated block.
 */
function withTextAnchor(
  content: ContentNode,
  anchorId: string,
): { content: ContentNode; quote: string } {
  const children = [...(content.children ?? [])];
  const index = children.findIndex((node) => node.type === 'paragraph');
  const target = index >= 0 ? children[index] : undefined;
  if (target === undefined) return { content, quote: '' };
  const first = target.children?.[0];
  const value = typeof first?.text === 'string' ? first.text : '';
  const quote = value.split(/\s+/)[0] ?? '';
  if (quote.length === 0) return { content, quote: '' };
  const rest = value.slice(quote.length);
  const anchored: ContentNode = {
    type: 'text',
    text: quote,
    marks: [{ type: 'anchor', attrs: { anchorIds: [anchorId] } }],
  };
  const replacement: ContentNode = {
    ...target,
    children: [
      anchored,
      ...(rest.length > 0 ? [{ type: 'text', text: rest }] : []),
      ...(target.children ?? []).slice(1),
    ],
  };
  children[index] = replacement;
  return { content: { ...content, children }, quote };
}

/**
 * Anchored performance seed: the 300-block stress tree plus an anchor every
 * tenth block with one primary branch to a new child, and a few code and
 * formula anchors. The app-level budgets then measure resolution work, not an
 * anchor-free document (the plain seeds have no anchors).
 */
function withAnchoredBranches(document: Document): Document {
  const createdIds = Object.keys(document.blocks);
  const add = (sourceBlockId: string, anchorId: string): void => {
    const targetId = crypto.randomUUID();
    document.blocks[targetId] = {
      id: targetId,
      content: contentOf(paragraph(`Anchor target for ${anchorId}.`)),
    };
    const siblings = Object.values(document.branches)
      .filter((candidate) => candidate.source.blockId === sourceBlockId)
      .map((candidate) => candidate.order)
      .sort();
    const record = branch(sourceBlockId, targetId, orderKeysAfter(siblings.at(-1) ?? null, 1)[0] ?? 'm');
    record.source.anchorId = anchorId;
    document.branches[record.id] = record;
  };

  for (const [index, blockId] of createdIds.entries()) {
    if (index % 10 !== 0) continue;
    const block = document.blocks[blockId];
    if (block === undefined) continue;
    const anchorId = `perf-anchor-text-${index}`;
    const anchored = withTextAnchor(block.content, anchorId);
    if (anchored.quote.length === 0) continue;
    block.content = anchored.content;
    document.anchors[anchorId] = {
      id: anchorId,
      blockId,
      kind: 'text',
      selector: { kind: 'text', quote: anchored.quote, occurrenceHint: 1 },
      quote: anchored.quote,
      occurrenceHint: 1,
    };
    add(blockId, anchorId);
  }

  const chapter = document.chapters[0];
  if (chapter === undefined) throw new Error('missing seed chapter');
  for (let index = 0; index < 3; index += 1) {
    const codeId = crypto.randomUUID();
    const codeAnchorId = `perf-anchor-code-${index}`;
    const codeText = `const total${index} = sum(matrix, vector);\nreturn total${index};`;
    document.blocks[codeId] = {
      id: codeId,
      content: contentOf({
        type: 'codeBlock',
        attrs: {
          text: codeText,
          language: 'typescript',
          anchorIds: [codeAnchorId],
        },
      }),
    };
    chapter.topLevelBlockIds.push(codeId);
    document.anchors[codeAnchorId] = {
      id: codeAnchorId,
      blockId: codeId,
      kind: 'code',
      selector: {
        kind: 'code',
        form: 'range',
        quote: 'sum(matrix, vector)',
        prefix: `const total${index} = `,
        suffix: ';',
        occurrenceHint: 1,
        startOffset: `const total${index} = `.length,
        endOffset: `const total${index} = `.length + 'sum(matrix, vector)'.length,
        lineStart: 1,
        lineEnd: 1,
      },
      quote: 'sum(matrix, vector)',
      occurrenceHint: 1,
    };
    add(codeId, codeAnchorId);

    const formulaId = crypto.randomUUID();
    const formulaAnchorId = `perf-anchor-formula-${index}`;
    const latex = `E_${index} = mc^2`;
    document.blocks[formulaId] = {
      id: formulaId,
      content: contentOf({
        type: 'mathBlock',
        attrs: { latex, anchorIds: [formulaAnchorId] },
      }),
    };
    chapter.topLevelBlockIds.push(formulaId);
    document.anchors[formulaAnchorId] = {
      id: formulaAnchorId,
      blockId: formulaId,
      kind: 'formula',
      selector: { kind: 'formula', form: 'whole', latex },
      quote: latex,
    };
    add(formulaId, formulaAnchorId);
  }

  document.updatedAt = new Date().toISOString();
  return document;
}

/**
 * Mixed realistic performance seed.
 *
 * A note is not 1,000 identical paragraphs: it has a deep chain, a wide sibling
 * group, callout lanes, formulas, code, tables, long paragraphs, anchors and
 * reference edges. Those are the structures that stress the editor projection,
 * anchor resolution, KaTeX/lowlight and the edge overlay. Counts are a mixture,
 * not a flat list, and callout children are included in the total.
 */
function performanceMixedDocument(count = 1000): Document {
  const document = createCoreDocument({ title: `${count} mixed blocks`, chapterTitle: 'Main' });
  const second = {
    id: crypto.randomUUID(),
    title: 'Appendix',
    topLevelBlockIds: [] as string[],
  };
  document.chapters.push(second);
  const main = document.chapters[0];
  if (main === undefined) throw new Error('missing seed chapter');

  const longText = (index: number): string =>
    `Long study paragraph ${index}. ` +
    'A characteristic polynomial det(A − λI) = 0 links eigenvalues, trace and determinant; ' +
    'the quick brown fox jumps over the lazy dog while the proof continues across several lines of reasoning. '.repeat(8);

  const codeText = (index: number): string =>
    Array.from(
      { length: 10 },
      (_, line) => `const value${index}_${line} = sum(matrix, vector); // ${line}`,
    ).join('\n');

  const bodyFor = (index: number): ContentNode => {
    if (index % 37 === 0) {
      return contentOf(
        paragraph(`Table ${index} · comparison`),
        {
          type: 'table',
          children: Array.from({ length: 5 }, (_, row) => ({
            type: 'tableRow',
            children: Array.from({ length: 3 }, (_, col) => ({
              type: row === 0 ? 'tableHeader' : 'tableCell',
              children: [
                paragraph(
                  row === 0 ? `Column ${col + 1}` : `Cell ${row}.${col + 1} of ${index}`,
                ),
              ],
            })),
          })),
        },
      );
    }
    if (index % 13 === 0) {
      return contentOf({
        type: 'codeBlock',
        attrs: { language: 'typescript' },
        children: [text(codeText(index))],
      });
    }
    if (index % 11 === 0) {
      return contentOf(
        paragraph(`Formula ${index}`),
        {
          type: 'mathBlock',
          attrs: { latex: `E_${index} = mc^2 + \\sum_{i=1}^{n} x_i^2` },
        },
      );
    }
    if (index % 5 === 0) {
      return contentOf(
        heading(3, `Topic ${index}`),
        paragraph(longText(index)),
        {
          type: 'bulletList',
          children: [
            { type: 'listItem', children: [paragraph(`First point about ${index}`)] },
            { type: 'listItem', children: [paragraph(`Second point about ${index}`)] },
          ],
        },
      );
    }
    if (index % 7 === 0) {
      return contentOf(
        paragraph(`Claim ${index}. The proof follows.`),
        {
          type: 'blockquote',
          children: [
            paragraph(`A quoted remark about ${index} with a short supporting sentence.`),
          ],
        },
      );
    }
    if (index % 9 === 0) return contentOf(paragraph(longText(index)));
    return contentOf(
      paragraph(
        `Block ${index}: a short line of study text with an equation-like token x${index}.`,
      ),
    );
  };

  const addBlock = (content: ContentNode, chapterId: string, parentId: string | null): string => {
    const id = crypto.randomUUID();
    document.blocks[id] = { id, content };
    if (parentId === null) {
      const chapter = document.chapters.find((candidate) => candidate.id === chapterId) ?? main;
      chapter.topLevelBlockIds.push(id);
    } else {
      const siblings = Object.values(document.branches)
        .filter(
          (candidate) =>
            candidate.role === 'primary' && candidate.source.blockId === parentId,
        )
        .map((candidate) => candidate.order)
        .sort();
      const record = branch(parentId, id, orderKeysAfter(siblings.at(-1) ?? null, 1)[0] ?? 'm');
      document.branches[record.id] = record;
    }
    return id;
  };

  let index = 0;
  const nextBody = (): ContentNode => {
    const body = bodyFor(index);
    index += 1;
    return body;
  };

  // 1) A 24-level deep chain under the first root: deep enough to exercise
  // ancestor order and nested wrappers without turning the note into an
  // adversarial 100-level scroll.
  let current = addBlock(nextBody(), main.id, null);
  for (let depth = 1; depth < 24; depth += 1) {
    current = addBlock(nextBody(), main.id, current);
  }

  // 2) Four wide sibling groups (60 + 3 × 40 direct children): the below-stack
  // and right-group placement paths at realistic fan-out.
  const wide = addBlock(nextBody(), main.id, null);
  for (let child = 0; child < 60; child += 1) addBlock(nextBody(), main.id, wide);
  for (let group = 0; group < 3; group += 1) {
    const parent = addBlock(nextBody(), main.id, null);
    for (let child = 0; child < 40; child += 1) addBlock(nextBody(), main.id, parent);
  }

  // 3) A balanced forest for the rest; every fourth root goes to the appendix.
  let wave = 0;
  while (index < count) {
    const chapterId = wave % 4 === 3 ? second.id : main.id;
    const root = addBlock(nextBody(), chapterId, null);
    for (let child = 0; child < 3 && index < count; child += 1) {
      const childId = addBlock(nextBody(), chapterId, root);
      for (let grand = 0; grand < 3 && index < count; grand += 1) {
        addBlock(nextBody(), chapterId, childId);
      }
    }
    wave += 1;
  }

  // 4) Anchored children: text callouts on every 10th block, plus formula and
  // code anchors on a slice of the atomic blocks.
  const ids = Object.keys(document.blocks);
  for (const [position, blockId] of ids.entries()) {
    if (position % 10 !== 0) continue;
    const block = document.blocks[blockId];
    if (block === undefined) continue;
    const anchorId = `perf-mixed-text-${position}`;
    const anchored = withTextAnchor(block.content, anchorId);
    if (anchored.quote.length === 0) continue;
    block.content = anchored.content;
    document.anchors[anchorId] = {
      id: anchorId,
      blockId,
      kind: 'text',
      selector: { kind: 'text', quote: anchored.quote, occurrenceHint: 1 },
      quote: anchored.quote,
      occurrenceHint: 1,
    };
    const target = crypto.randomUUID();
    document.blocks[target] = {
      id: target,
      content: contentOf(paragraph(`Callout on “${anchored.quote}” from block ${position}.`)),
    };
    const record = branch(blockId, target, 'm');
    record.source.anchorId = anchorId;
    document.branches[record.id] = record;
  }

  for (const [position, blockId] of ids.entries()) {
    if (position % 23 !== 0) continue;
    const block = document.blocks[blockId];
    if (block === undefined) continue;
    const children = block.content.children ?? [];
    const formula = children.find((node) => node.type === 'mathBlock');
    const code = children.find((node) => node.type === 'codeBlock');
    if (formula === undefined && code === undefined) continue;
    if (formula !== undefined) {
      const anchorId = `perf-mixed-formula-${position}`;
      formula.attrs = { ...(formula.attrs ?? {}), anchorIds: [anchorId] };
      const latex = typeof formula.attrs['latex'] === 'string' ? formula.attrs['latex'] : '';
      document.anchors[anchorId] = {
        id: anchorId,
        blockId,
        kind: 'formula',
        selector: { kind: 'formula', form: 'whole', latex },
        quote: latex,
      };
    } else if (code !== undefined) {
      const anchorId = `perf-mixed-code-${position}`;
      code.attrs = { ...(code.attrs ?? {}), anchorIds: [anchorId] };
      const source = code.children?.map((node) => node.text ?? '').join('') ?? '';
      const quote = 'sum(matrix, vector)';
      const start = source.indexOf(quote);
      if (start >= 0) {
        document.anchors[anchorId] = {
          id: anchorId,
          blockId,
          kind: 'code',
          selector: {
            kind: 'code',
            form: 'range',
            quote,
            occurrenceHint: 1,
            startOffset: start,
            endOffset: start + quote.length,
            lineStart: 1,
            lineEnd: 1,
          },
          quote,
          occurrenceHint: 1,
        };
      }
    }
  }

  // 5) Reference edges across the forest.
  const all = Object.keys(document.blocks);
  for (let position = 0; position < all.length; position += 15) {
    const source = all[position];
    const target = all[(position * 7 + 11) % all.length];
    if (source === undefined || target === undefined || source === target) continue;
    const record: Branch = {
      id: crypto.randomUUID(),
      source: { blockId: source },
      targetBlockId: target,
      role: 'reference',
      order: orderKeysAfter(null, 1)[0] ?? 'm',
    };
    document.branches[record.id] = record;
  }

  document.updatedAt = new Date().toISOString();
  return document;
}

function performanceDocument(count = 300, anchored = false): Document {
  const document = createCoreDocument({ title: `${count} blocks`, chapterTitle: 'Stress test' });
  const chapter = document.chapters[0];
  if (chapter === undefined) throw new Error('missing seed chapter');
  const roots: string[] = [];
  for (let index = 0; index < 8; index += 1) {
    const id = crypto.randomUUID();
    const content = contentOf(
      heading(2, `Topic ${index + 1}`),
      paragraph(`Top-level block ${index + 1}. The quick brown fox jumps over the lazy dog.`),
    );
    document.blocks[id] = { id, content };
    chapter.topLevelBlockIds.push(id);
    roots.push(id);
  }
  const queue = [...roots];
  let total = roots.length;
  let cursor = 0;
  while (total < count && queue.length > 0) {
    const parent = queue[cursor % queue.length];
    cursor += 1;
    if (parent === undefined) break;
    const batch = total < count * 0.8 ? 3 : 1;
    const keys = orderKeysAfter(null, batch);
    for (let index = 0; index < batch && total < count; index += 1) {
      const id = crypto.randomUUID();
      const depthLabel = `${total + 1}`;
      document.blocks[id] = {
        id,
        content: contentOf(paragraph(`Block ${depthLabel}: a short line of study text with an equation-like token x${depthLabel}.`)),
      };
      const record = branch(parent, id, keys[index] ?? 'm');
      document.branches[record.id] = record;
      queue.push(id);
      total += 1;
    }
  }
  if (anchored) withAnchoredBranches(document);
  document.updatedAt = new Date().toISOString();
  return document;
}

export async function seedDocument(
  kind: 'demo' | 'performance' | 'performance-1000' | 'performance-anchors' | 'performance-mixed' | 'performance-mixed-2000',
): Promise<{
  snapshot: OpenDocumentSnapshot;
  library: LibraryView;
}> {
  if (!seedAllowed()) throw new Error('seeding is disabled');
  const document =
    kind === 'demo'
      ? demoDocument()
      : kind === 'performance-mixed' || kind === 'performance-mixed-2000'
        ? performanceMixedDocument(kind === 'performance-mixed-2000' ? 2000 : 1000)
        : performanceDocument(
            kind === 'performance-1000' ? 1000 : 300,
            kind === 'performance-anchors',
          );
  const packagePath = await writeSeedDocument(document.title, document);
  const opened = await openStore(packagePath);
  if ('error' in opened) throw new Error(opened.error);
  if ('recovery' in opened) throw new Error(opened.recovery.reason);
  return { snapshot: opened.snapshot, library: await scanLibraryAfterChange() };
}
