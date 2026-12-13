import { ChevronDown, ChevronRight, FileText, FileWarning, Folder, FolderPlus, MoreHorizontal, NotebookText, Plus, RefreshCw, Search, TriangleAlert } from 'lucide-react';
import { type LibraryDocumentNode, type LibraryFolderNode, type LibraryTreeNode } from '../../../shared/api';
import { type MenuEntry, useShell } from '../state/shell';
import { createNewDocument, libraryMutationsEnabled, locateLibrary, moveVaultEntryTo, openLibrary, openLibraryMenu, openNewFolderDialog, openPath, openVaultFolderMenu, refreshLibrary, removeRecentLibrary, revealLibraryPath, switchLibrary } from '../actions';
import { markdownTitleSuffix } from '../lib/library-rows';
import { recoveryStatusLabel } from '../lib/recovery';
import { shortcutHint } from '../../../shared/shortcuts';
import { sidebarTreeIndent } from '../lib/sidebar-rows';
import { useMemo, useState } from 'react';

/** Library section extracted from Sidebar.tsx (R-08b2). */

function libraryDisplayName(libraryPath: string | undefined): string {
  if (libraryPath === undefined || libraryPath.length === 0) return 'Library';
  return libraryPath.split('/').filter((part) => part.length > 0).at(-1) ?? 'Library';
}

/**
 * Filter the vault tree by name. A folder survives when it matches or any
 * descendant does; a matching folder keeps all its children visible.
 */
function filterLibraryTree(nodes: LibraryTreeNode[], query: string): LibraryTreeNode[] {
  const value = query.trim().toLowerCase();
  if (value.length === 0) return nodes;
  const filtered: LibraryTreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'folder') {
      const children = filterLibraryTree(node.children, value);
      if (node.name.toLowerCase().includes(value)) {
        filtered.push(node);
      } else if (children.length > 0) {
        filtered.push({ ...node, children });
      }
      continue;
    }
    if (node.summary.title.toLowerCase().includes(value) || node.name.toLowerCase().includes(value)) {
      filtered.push(node);
    }
  }
  return filtered;
}

/** Every folder in the tree, for expansion during a filtered search. */
function folderKeys(nodes: LibraryTreeNode[]): string[] {
  const keys: string[] = [];
  const walk = (list: LibraryTreeNode[]): void => {
    for (const node of list) {
      if (node.kind !== 'folder') continue;
      keys.push(node.relativePath);
      walk(node.children);
    }
  };
  walk(nodes);
  return keys;
}

const VAULT_DND_MIME = 'application/x-noteforest-vault-path';

function trimTrailingSeparators(value: string): string {
  return value.replace(/[\\/]+$/, '');
}

function parentDirectoryOf(value: string): string {
  const trimmed = trimTrailingSeparators(value);
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return idx <= 0 ? '' : trimmed.slice(0, idx);
}

/**
 * True when dragging `sourcePath` onto `targetFolderPath` is a valid move:
 * not onto itself, not already directly inside that folder, and not into its
 * own descendant folder.
 */
export function canDropVaultEntry(sourcePath: string, targetFolderPath: string): boolean {
  const src = trimTrailingSeparators(sourcePath);
  const dst = trimTrailingSeparators(targetFolderPath);
  if (src.length === 0 || dst.length === 0) return false;
  if (src === dst) return false;
  if (parentDirectoryOf(src) === dst) return false;
  if (dst.startsWith(`${src}/`) || dst.startsWith(`${src}\\`)) return false;
  return true;
}

interface LibraryDndProps {
  enabled: boolean;
  dragSource: string | null;
  dropTarget: string | null;
  onDragStartPath: (path: string) => void;
  onDragEndPath: () => void;
  onDropTargetChange: (path: string | null) => void;
  onDropEntry: (sourcePath: string, targetFolderPath: string) => void;
}

function LibraryDocumentRow({
  node,
  depth,
  isOpen,
  isActive,
  dnd,
}: {
  node: LibraryDocumentNode;
  depth: number;
  isOpen: boolean;
  isActive: boolean;
  dnd: LibraryDndProps;
}): JSX.Element {
  const summary = node.summary;
  const markdown = node.kind === 'markdown' ? markdownTitleSuffix(summary.title) : null;
  return (
    <div
      role="treeitem"
      aria-level={depth}
      aria-label={summary.title}
      aria-selected={isActive}
      className="nf-library-row"
      data-active={isActive}
      data-vault-path={node.path}
      data-dragging={dnd.dragSource === node.path ? 'true' : undefined}
      draggable={dnd.enabled}
      onDragStart={(event) => {
        if (!dnd.enabled) return;
        event.stopPropagation();
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(VAULT_DND_MIME, node.path);
        event.dataTransfer.setData('text/plain', node.path);
        dnd.onDragStartPath(node.path);
      }}
      onDragEnd={() => dnd.onDragEndPath()}
      style={{ paddingInlineStart: sidebarTreeIndent(depth) }}
    >
      <button
        type="button"
        className="nf-library-open"
        data-library-document="true"
        data-library-kind={node.kind}
        data-doc-status={summary.status}
        title={
          summary.status === 'ok'
            ? node.path
            : `${node.path}\n${summary.reasonDetails ?? summary.reason ?? ''}`
        }
        onClick={() => void openPath(node.path)}
        onContextMenu={(event) => {
          event.preventDefault();
          openLibraryMenu(node.path, { x: event.clientX, y: event.clientY });
        }}
      >
        <span className="nf-library-chevron-spacer" aria-hidden="true" />
        {summary.status === 'ok' ? (
          markdown !== null ? (
            <FileText
              size={13}
              strokeWidth={1.5}
              className="nf-library-markdown-icon"
              data-library-icon="markdown"
              aria-hidden="true"
            />
          ) : (
            <NotebookText
              size={13}
              strokeWidth={1.5}
              className="nf-library-note-icon"
              data-library-icon="note"
              aria-hidden="true"
            />
          )
        ) : (
          <FileWarning
            size={13}
            strokeWidth={1.5}
            className="nf-library-warning-icon"
            aria-hidden="true"
          />
        )}
        <span className="nf-library-copy">
          <span className="nf-library-title">
            {markdown === null ? (
              summary.title
            ) : (
              <>
                {markdown.base}
                <span className="nf-library-suffix" data-library-suffix="markdown">
                  {markdown.suffix}
                </span>
              </>
            )}
          </span>
          {summary.status === 'ok' ? null : (
            <span className="nf-library-reason" data-doc-reason="true">
              {summary.reason ?? 'This note couldn’t be read.'}
            </span>
          )}
        </span>
        {summary.status === 'ok' ? null : (
          <span className="nf-library-status" data-doc-status-label="true">
            {recoveryStatusLabel(summary.status)}
          </span>
        )}
        {isOpen ? <span className="nf-open-dot" aria-label="Open" /> : null}
      </button>
      <button
        type="button"
        className="nf-row-menu"
        aria-label={`Actions for ${summary.title}`}
        onClick={(event) => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          openLibraryMenu(node.path, {
            x: rect.left - 140,
            y: rect.bottom + 2,
          });
        }}
      >
        <MoreHorizontal size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  );
}

function LibraryFolderItem({
  node,
  depth,
  expandedKeys,
  onToggle,
  isOpen,
  activeTab,
  dnd,
}: {
  node: LibraryFolderNode;
  depth: number;
  expandedKeys: ReadonlySet<string>;
  onToggle: (relativePath: string) => void;
  isOpen: (path: string) => boolean;
  activeTab: string | null;
  dnd: LibraryDndProps;
}): JSX.Element {
  const expanded = expandedKeys.has(node.relativePath);
  const canDropHere =
    dnd.enabled && dnd.dragSource !== null && canDropVaultEntry(dnd.dragSource, node.path);
  return (
    <div
      role="treeitem"
      aria-level={depth}
      aria-label={`${node.name} folder`}
      aria-expanded={expanded}
      className="nf-library-folder-item"
      data-library-folder="true"
      data-vault-path={node.path}
      data-expanded={expanded}
    >
      <button
        type="button"
        className="nf-library-folder-row"
        aria-label={node.name}
        aria-expanded={expanded}
        data-drop-target={dnd.dropTarget === node.path ? 'true' : undefined}
        data-dragging={dnd.dragSource === node.path ? 'true' : undefined}
        draggable={dnd.enabled}
        style={{ paddingInlineStart: sidebarTreeIndent(depth) }}
        onDragStart={(event) => {
          if (!dnd.enabled) return;
          event.stopPropagation();
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData(VAULT_DND_MIME, node.path);
          event.dataTransfer.setData('text/plain', node.path);
          dnd.onDragStartPath(node.path);
        }}
        onDragEnd={() => dnd.onDragEndPath()}
        onDragOver={(event) => {
          if (!canDropHere) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'move';
          if (dnd.dropTarget !== node.path) dnd.onDropTargetChange(node.path);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            if (dnd.dropTarget === node.path) dnd.onDropTargetChange(null);
          }
        }}
        onDrop={(event) => {
          const source =
            dnd.dragSource ?? event.dataTransfer.getData(VAULT_DND_MIME);
          if (!dnd.enabled || !source || !canDropVaultEntry(source, node.path)) return;
          event.preventDefault();
          event.stopPropagation();
          dnd.onDropEntry(source, node.path);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          openVaultFolderMenu(node.path, { x: event.clientX, y: event.clientY });
        }}
        onClick={() => onToggle(node.relativePath)}
      >
        <ChevronRight
          size={12}
          strokeWidth={1.5}
          className={expanded ? 'nf-chevron-open nf-library-folder-chevron' : 'nf-library-folder-chevron'}
          aria-hidden="true"
        />
        <Folder size={13} strokeWidth={1.5} className="nf-library-folder-icon" aria-hidden="true" />
        <span className="nf-library-title" title={node.path}>
          {node.name}
        </span>
        {node.warning === undefined ? null : (
          <span
            className="nf-library-warning-icon"
            data-library-folder-warning="true"
            title={node.warning}
          >
            <TriangleAlert size={11} strokeWidth={1.5} aria-hidden="true" />
          </span>
        )}
        <span className="nf-row-menu-spacer" aria-hidden="true" />
      </button>
      {expanded ? (
        <div role="group" className="nf-library-children">
          {node.children.map((child) =>
            child.kind === 'folder' ? (
              <LibraryFolderItem
                key={child.path}
                node={child}
                depth={depth + 1}
                expandedKeys={expandedKeys}
                onToggle={onToggle}
                isOpen={isOpen}
                activeTab={activeTab}
                dnd={dnd}
              />
            ) : (
              <LibraryDocumentRow
                key={child.path}
                node={child}
                depth={depth + 1}
                isOpen={isOpen(child.path)}
                isActive={activeTab === child.path}
                dnd={dnd}
              />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

export function LibrarySection(): JSX.Element {
  const library = useShell((state) => state.library);
  const tabs = useShell((state) => state.tabs);
  const activeTab = useShell((state) => state.activeTab);
  const openDialog = useShell((state) => state.openDialog);
  const expanded = useShell((state) => state.expandedLibraryFolders);
  const toggleLibraryFolder = useShell((state) => state.toggleLibraryFolder);
  const [query, setQuery] = useState('');
  const [dragSource, setDragSource] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const documents = library?.documents ?? [];
  const tree = library?.tree ?? [];
  const libraryPath = library?.libraryPath ?? '';
  const libraryName = library?.libraryName ?? libraryDisplayName(libraryPath);
  const missing = library?.missing === true;
  const noLibrary = library !== null && libraryPath.length === 0;
  const filtered = useMemo(() => filterLibraryTree(tree, query), [tree, query]);
  const searching = query.trim().length > 0;
  const expandedKeys = useMemo(
    () => new Set(searching ? folderKeys(filtered) : expanded),
    [searching, filtered, expanded],
  );
  // Library organization is app-level: Read mode never disables it (design §6).
  const vaultEnabled = useMemo(() => libraryMutationsEnabled(), [library]);
  const dnd: LibraryDndProps = {
    enabled: vaultEnabled && !missing && !noLibrary,
    dragSource,
    dropTarget,
    onDragStartPath: (sourcePath) => {
      setDragSource(sourcePath);
      setDropTarget(null);
    },
    onDragEndPath: () => {
      setDragSource(null);
      setDropTarget(null);
    },
    onDropTargetChange: (targetPath) => setDropTarget(targetPath),
    onDropEntry: (sourcePath, targetFolderPath) => {
      setDragSource(null);
      setDropTarget(null);
      void moveVaultEntryTo(sourcePath, targetFolderPath);
    },
  };

  const openPaths = useMemo(() => new Set(tabs.map((tab) => tab.packagePath)), [tabs]);
  const isOpen = (path: string): boolean => openPaths.has(path);

  const openSwitcher = (anchor: { x: number; y: number }): void => {
    const entries: MenuEntry[] = [];
    for (const recent of library?.libraries ?? []) {
      entries.push({
        id: `library-switch-${recent.path}`,
        label: recent.name,
        ...(recent.parentPath === undefined ? {} : { description: recent.parentPath }),
        checked: recent.active,
        onSelect: () => {
          if (!recent.active) void switchLibrary(recent.path);
        },
      });
    }
    if (entries.length === 0) {
      entries.push({
        id: 'library-empty',
        label: 'No recent libraries',
        disabled: true,
      });
    }
    entries.push(
      { id: 'sep-library', label: '', separator: true },
      {
        id: 'library-new-folder',
        label: 'New folder…',
        disabled: missing || noLibrary || !vaultEnabled,
        ...(vaultEnabled && !missing && !noLibrary
          ? { onSelect: () => openNewFolderDialog(libraryPath) }
          : {}),
      },
      {
        id: 'library-open',
        label: 'Open folder as library…',
        onSelect: () => void openLibrary(),
      },
      {
        id: 'library-new',
        label: 'New library…',
        onSelect: () => openDialog({ kind: 'new-library' }),
      },
      {
        id: 'library-refresh',
        label: 'Refresh',
        onSelect: () => void refreshLibrary(),
      },
      {
        id: 'library-reveal',
        label: 'Reveal in Finder',
        onSelect: () => void revealLibraryPath(libraryPath),
      },
    );
    useShell.getState().openContextMenu(anchor.x, anchor.y, entries);
  };

  if (library === null) {
    return (
      <section className="nf-sidebar-section nf-library-section" aria-label="Library">
        <p className="nf-empty-line">Loading library…</p>
      </section>
    );
  }

  return (
    <section className="nf-sidebar-section nf-library-section" aria-label="Library">
      <div className="nf-section-head nf-library-head">
        <button
          type="button"
          className="nf-library-switcher"
          data-library-switcher="true"
          data-library-name={libraryName}
          title={libraryPath.length > 0 ? libraryPath : 'No library open'}
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            openSwitcher({ x: rect.left, y: rect.bottom + 2 });
          }}
        >
          <span className="nf-library-name">{libraryName}</span>
          <ChevronDown size={12} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <span className="nf-section-tail">
          {/* Hidden at zero (design §4); the library name is the title. */}
          {documents.length === 0 ? null : (
            <span className="nf-section-count" data-library-count="true">
              {documents.length}
            </span>
          )}
          <button
            type="button"
            className="nf-icon-button nf-section-add"
            data-library-new-folder="true"
            aria-label="New folder"
            title={
              missing || noLibrary
                ? 'Open a library before creating a folder'
                : 'New folder'
            }
            disabled={missing || noLibrary || !vaultEnabled}
            onClick={() => openNewFolderDialog(libraryPath)}
          >
            <FolderPlus size={13} strokeWidth={1.6} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nf-icon-button nf-section-add"
            data-library-new="true"
            aria-label="New note"
            title={
              missing || noLibrary
                ? 'Open a library before creating a note'
                : `New note (${shortcutHint('new-note')})`
            }
            disabled={missing || noLibrary}
            onClick={() => void createNewDocument()}
          >
            <Plus size={13} strokeWidth={1.6} aria-hidden="true" />
          </button>
        </span>
      </div>
      {missing ? (
        <div className="nf-library-missing" data-library-missing="true">
          <p className="nf-library-missing-title">Library not found</p>
          <p className="nf-library-missing-path" data-library-missing-path="true" title={libraryPath}>
            {libraryPath}
          </p>
          <div className="nf-library-missing-actions">
            <button
              type="button"
              className="nf-text-button"
              data-library-locate="true"
              onClick={() => void locateLibrary(libraryPath)}
            >
              Locate…
            </button>
            <button
              type="button"
              className="nf-text-button"
              data-library-remove="true"
              onClick={() => void removeRecentLibrary(libraryPath)}
            >
              Remove from recents
            </button>
            <button
              type="button"
              className="nf-text-button"
              data-library-open-another="true"
              onClick={() => void openLibrary()}
            >
              Open another…
            </button>
          </div>
        </div>
      ) : noLibrary ? (
        <div className="nf-library-missing" data-library-none="true">
          <p className="nf-library-missing-title">No library open</p>
          <p className="nf-library-missing-copy">
            Open a folder of NoteForest notes as your library.
          </p>
          <div className="nf-library-missing-actions">
            <button
              type="button"
              className="nf-text-button"
              data-library-open-another="true"
              onClick={() => void openLibrary()}
            >
              Open folder as library…
            </button>
            <button
              type="button"
              className="nf-text-button"
              data-library-new-library="true"
              onClick={() => openDialog({ kind: 'new-library' })}
            >
              New library…
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="nf-library-search-row">
            <div className="nf-library-search">
              <Search size={13} strokeWidth={1.5} aria-hidden="true" />
              <input
                type="search"
                value={query}
                placeholder="Filter library"
                aria-label="Filter library"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            {/* Plan #8: the filter-row refresh is the same action as the switcher
                menu's Refresh, not a second path: it calls refreshLibrary(). */}
            <button
              type="button"
              className="nf-library-refresh"
              data-library-refresh="true"
              aria-label="Refresh library"
              title="Refresh library"
              onClick={() => void refreshLibrary()}
            >
              <RefreshCw size={13} strokeWidth={1.6} aria-hidden="true" />
            </button>
          </div>
          <div
            className="nf-library-list"
            role="tree"
            aria-label="Library files"
            data-drop-target={
              libraryPath.length > 0 && dropTarget === libraryPath ? 'true' : undefined
            }
            onDragOver={(event) => {
              if (!dnd.enabled || dragSource === null || !canDropVaultEntry(dragSource, libraryPath)) {
                return;
              }
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              if (dropTarget !== libraryPath) setDropTarget(libraryPath);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                if (dropTarget === libraryPath) setDropTarget(null);
              }
            }}
            onDrop={(event) => {
              const source = dragSource ?? event.dataTransfer.getData(VAULT_DND_MIME);
              if (!dnd.enabled || !source || !canDropVaultEntry(source, libraryPath)) return;
              event.preventDefault();
              dnd.onDropEntry(source, libraryPath);
            }}
          >
            {filtered.length === 0 ? (
              <p className="nf-empty-line" data-library-empty="true">
                {documents.length === 0 && tree.length === 0
                  ? 'No notes yet. Use + to create one.'
                  : searching
                    ? 'No matching entries.'
                    : 'This folder is empty.'}
              </p>
            ) : (
              filtered.map((node) =>
                node.kind === 'folder' ? (
                  <LibraryFolderItem
                    key={node.path}
                    node={node}
                    depth={1}
                    expandedKeys={expandedKeys}
                    onToggle={toggleLibraryFolder}
                    isOpen={isOpen}
                    activeTab={activeTab}
                    dnd={dnd}
                  />
                ) : (
                  <LibraryDocumentRow
                    key={node.path}
                    node={node}
                    depth={1}
                    isOpen={isOpen(node.path)}
                    isActive={activeTab === node.path}
                    dnd={dnd}
                  />
                ),
              )
            )}
          </div>
        </>
      )}
    </section>
  );
}

