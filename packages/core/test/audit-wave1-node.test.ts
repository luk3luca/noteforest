import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createContext,
  createDocument,
  stringifyDocument,
} from '../src/index.js';
import {
  BackupManager,
  NodeAssetStore,
  NodeDocumentRepository,
  backupAssetReferences,
  backupsDirForPackage,
  canonicalPackagePath,
  createDocumentPackage,
  openDocumentPackage,
  recordRecentDocument,
  restoreCandidateToPackage,
  scanVaultTree,
  writeDocumentPackageCopy,
  type DocumentStore,
} from '../src/node/index.js';
import { sha256Hex } from '../src/node/paths.js';
import { makeTempDir, removeDir } from './helpers.js';

let root = '';
let library = '';
let appSupport = '';
let stores: DocumentStore[] = [];

beforeEach(async () => {
  root = await makeTempDir('noteforest-audit-node-');
  library = path.join(root, 'library');
  appSupport = path.join(root, 'support');
  await fs.mkdir(library, { recursive: true });
  await fs.mkdir(appSupport, { recursive: true });
});

afterEach(async () => {
  for (const store of stores) await store.close().catch(() => undefined);
  stores = [];
  await removeDir(root);
});

describe('Wave 1 audit: Node persistence, locks, recovery, vault, recent', () => {
  it('H-05: close() serializes with refreshLock() and saveInternal checks lockHandle.isHeld()', async () => {
    const created = await createDocumentPackage(
      library,
      { title: 'Lock Lifecycle' },
      { appSupportDir: appSupport, registerRecent: false, heartbeatIntervalMs: 0 },
    );
    if (!created.ok) throw new Error(created.error.message);
    stores.push(created.store);

    const [refreshRes, closeRes] = await Promise.all([
      created.store.refreshLock(),
      created.store.close(),
    ]);
    expect(closeRes.released).toBe(true);
    expect(refreshRes.ok).toBe(false);
    await expect(created.store.refreshLock()).resolves.toMatchObject({ ok: false });
    expect(await created.store.readLock()).toBeNull();

    const opened = await openDocumentPackage(created.packagePath, {
      appSupportDir: appSupport,
      registerRecent: false,
      heartbeatIntervalMs: 0,
    });
    expect(opened.status).toBe('editable');
    stores.push(opened.store);

    const lockPath = opened.store.lockPath!;
    const stolen = JSON.parse(await fs.readFile(lockPath, 'utf8')) as { token: string };
    stolen.token = 'stolen-token';
    await fs.writeFile(lockPath, JSON.stringify(stolen));

    opened.store.apply({ type: 'document.rename', title: 'Should Fail' });
    const saveRes = await opened.store.save();
    expect(saveRes.ok).toBe(false);
    if (!saveRes.ok) expect(saveRes.error.code).toBe('lock-lost');
    expect(opened.store.lockLost).toBe(true);
  });

  it('H-06 & H-08: canonicalPackagePath deduplicates symlinks and concurrent repository.open coalesces', async () => {
    const created = await createDocumentPackage(
      library,
      { title: 'Canonical' },
      { appSupportDir: appSupport, registerRecent: false, heartbeatIntervalMs: 0 },
    );
    if (!created.ok) throw new Error(created.error.message);
    await created.store.close();

    const linkPath = path.join(root, 'library-link');
    await fs.symlink(library, linkPath);
    const viaLink = path.join(linkPath, path.basename(created.packagePath));
    expect(await canonicalPackagePath(viaLink)).toBe(created.packagePath);
    expect(backupsDirForPackage(appSupport, viaLink)).toBe(
      backupsDirForPackage(appSupport, created.packagePath),
    );

    const repo = new NodeDocumentRepository({
      appSupportDir: () => appSupport,
      defaultStoreOptions: { registerRecent: false, heartbeatIntervalMs: 0 },
    });
    const [r1, r2] = await Promise.all([repo.open(created.packagePath), repo.open(viaLink)]);
    expect(r1.status).toBe('editable');
    expect(r2.status).toBe('editable');
    expect(r1.store).toBe(r2.store);
    await repo.closeAll();
  });

  it('H-07: save({ overwriteExternal: true }) on a clean store clears dirtyFlag without mutating startDoc', async () => {
    const created = await createDocumentPackage(
      library,
      { title: 'Clean Overwrite' },
      { appSupportDir: appSupport, registerRecent: false, heartbeatIntervalMs: 0 },
    );
    if (!created.ok) throw new Error(created.error.message);
    stores.push(created.store);

    const docBefore = created.store.document!;
    const revBefore = docBefore.revision;
    const diskDoc = structuredClone(docBefore);
    diskDoc.title = 'External';
    await fs.writeFile(created.store.documentPath, stringifyDocument(diskDoc));

    const saved = await created.store.save({ overwriteExternal: true });
    expect(saved.ok).toBe(true);
    expect(created.store.hasUnsavedChanges).toBe(false);
    expect(docBefore.revision).toBe(revBefore);
    expect(created.store.document!.revision).toBeGreaterThan(revBefore);
  });

  it('H-09: backupAssetReferences inspects >50 backups and throws on unreadable backup files', async () => {
    const pkgPath = path.join(library, 'many-backups');
    await fs.mkdir(pkgPath, { recursive: true });
    const backupsDir = path.join(appSupport, 'many-backups');
    const manager = new BackupManager(backupsDir);
    const assetId = 'c'.repeat(64);
    const doc = createDocument({ title: 'Backups' }, createContext());
    doc.assets[assetId] = { id: assetId, path: `assets/${assetId}`, mime: 'image/png', sizeBytes: 1 };
    doc.blocks['b1'] = {
      id: 'b1',
      content: { type: 'doc', children: [{ type: 'image', attrs: { assetId } }] },
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
    doc.chapters[0]!.topLevelBlockIds.push('b1');

    const emptyDoc = createDocument({ title: 'Empty' }, createContext());
    await manager.create(stringifyDocument(doc), {
      kind: 'manual',
      revision: 1,
      now: new Date('2026-11-01T00:00:00.000Z'),
    });
    for (let i = 0; i < 55; i += 1) {
      await manager.create(stringifyDocument(emptyDoc), {
        kind: 'manual',
        revision: i + 2,
        now: new Date(Date.UTC(2026, 10, 2, 0, i, 0)),
      });
    }

    const refs = await backupAssetReferences(pkgPath, { backupsDir });
    expect(refs.assetIds).toContain(assetId);

    const badRecord = await manager.create(stringifyDocument(emptyDoc), {
      kind: 'manual',
      revision: 99,
      now: new Date('2026-11-03T00:00:00.000Z'),
    });
    await fs.chmod(badRecord.path, 0o000);
    try {
      await expect(backupAssetReferences(pkgPath, { backupsDir })).rejects.toThrow();
    } finally {
      await fs.chmod(badRecord.path, 0o644);
    }
  });

  it('H-10: restoreCandidateToPackage checks overwrite before mutating disk and rejects symlinked assets', async () => {
    const source = await createDocumentPackage(
      library,
      { title: 'Restore Source' },
      { appSupportDir: appSupport, registerRecent: false, heartbeatIntervalMs: 0 },
    );
    if (!source.ok) throw new Error(source.error.message);
    stores.push(source.store);

    const existingTarget = path.join(library, 'existing-target');
    await fs.mkdir(existingTarget, { recursive: true });
    await fs.writeFile(path.join(existingTarget, 'document.json'), stringifyDocument(source.document));

    const blocked = await restoreCandidateToPackage(
      source.store.documentPath,
      existingTarget,
      { overwrite: false },
    );
    expect(blocked.ok).toBe(false);
    await expect(fs.access(path.join(existingTarget, 'assets'))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const outsideFile = path.join(root, 'secret.txt');
    await fs.writeFile(outsideFile, 'secret');
    await fs.symlink(outsideFile, path.join(source.packagePath, 'assets', 'e'.repeat(64)));

    const copyTarget = path.join(library, 'copy-target');
    const copyRes = await writeDocumentPackageCopy({
      sourcePackagePath: source.packagePath,
      targetPackagePath: copyTarget,
      document: source.document,
    });
    expect(copyRes.ok).toBe(false);
  });

  it('M-07: openDocumentPackage distinguishes io-error, honors lockDir in readLock, and forwards migration metadata', async () => {
    const pkgPath = path.join(library, 'v1-note');
    await fs.mkdir(pkgPath, { recursive: true });
    const v1Doc = createDocument({ title: 'V1' }, createContext());
    (v1Doc as unknown as { schemaVersion: number }).schemaVersion = 1;
    await fs.writeFile(path.join(pkgPath, 'document.json'), JSON.stringify(v1Doc));

    const customLockDir = path.join(root, 'custom-locks');
    const opened = await openDocumentPackage(pkgPath, {
      appSupportDir: appSupport,
      lockDir: customLockDir,
      registerRecent: false,
      heartbeatIntervalMs: 0,
    });
    stores.push(opened.store);
    expect(opened.status).toBe('editable');
    expect(opened.migratedFrom).toBe(1);
    expect(opened.migrationsApplied?.length).toBeGreaterThan(0);
    const lockRecord = await opened.store.readLock();
    expect(lockRecord?.documentPath).toBe(await canonicalPackagePath(pkgPath));

    const dirPkg = path.join(library, 'dir-doc');
    await fs.mkdir(path.join(dirPkg, 'document.json'), { recursive: true });
    const badOpen = await openDocumentPackage(dirPkg, {
      appSupportDir: appSupport,
      mode: 'read',
      registerRecent: false,
    });
    expect(badOpen.readOnlyReason).toBe('io-error');
  });

  it('M-08: scanVaultTree scopes folder warnings to direct readdir errors', async () => {
    const folderA = path.join(library, 'folder-a');
    const folderB = path.join(folderA, 'folder-b');
    await fs.mkdir(folderB, { recursive: true });
    await fs.chmod(folderB, 0o000);
    try {
      const scan = await scanVaultTree(library);
      const nodeA = scan.nodes.find((n) => n.kind === 'folder' && n.name === 'folder-a');
      expect(nodeA?.kind).toBe('folder');
      if (nodeA?.kind === 'folder') {
        expect(nodeA.warning).toBeUndefined();
        const nodeB = nodeA.children.find((n) => n.kind === 'folder' && n.name === 'folder-b');
        expect(nodeB?.kind).toBe('folder');
        if (nodeB?.kind === 'folder') {
          expect(nodeB.warning).toBeDefined();
        }
      }
    } finally {
      await fs.chmod(folderB, 0o755);
    }
  });

  it('M-09: recent.ts serializes concurrent updates and aborts on non-ENOENT read errors', async () => {
    const entries = Array.from({ length: 10 }, (_, idx) => ({
      documentId: `doc-${idx}`,
      title: `Note ${idx}`,
      path: path.join(library, `note-${idx}`),
    }));
    await Promise.all(
      entries.map((entry) => recordRecentDocument(entry, { appSupportDir: appSupport })),
    );
    const latest = await recordRecentDocument(
      { documentId: 'doc-final', title: 'Final', path: path.join(library, 'note-final') },
      { appSupportDir: appSupport },
    );
    expect(latest.items).toHaveLength(11);

    const badSupport = path.join(root, 'bad-support');
    await fs.mkdir(path.join(badSupport, 'recent-documents.json'), { recursive: true });
    await expect(
      recordRecentDocument(
        { documentId: 'x', title: 'X', path: path.join(library, 'x') },
        { appSupportDir: badSupport },
      ),
    ).rejects.toThrow();
  });

  it('M-10: NodeAssetStore.read rejects symlinked asset files', async () => {
    const pkgPath = path.join(library, 'asset-pkg');
    const assetsRoot = path.join(pkgPath, 'assets');
    await fs.mkdir(assetsRoot, { recursive: true });
    const target = path.join(root, 'outside.bin');
    const data = Buffer.from('hello');
    await fs.writeFile(target, data);
    const id = sha256Hex(data);
    await fs.symlink(target, path.join(assetsRoot, id));

    const assetStore = new NodeAssetStore({ packagePath: pkgPath });
    const res = await assetStore.read(id);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('unreadable');
  });
});
