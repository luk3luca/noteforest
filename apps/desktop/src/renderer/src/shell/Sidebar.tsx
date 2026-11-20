import { Activity, Anchor, BookOpen, ChevronDown, ChevronRight, FileText, FileWarning, Folder, FolderPlus, Library, ListTree, MoreHorizontal, NotebookText, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, SeparatorHorizontal, Settings, TriangleAlert } from 'lucide-react';
import {
  Button,
  Tree,
  TreeItem,
  TreeItemContent,
  type Selection,
} from 'react-aria-components';
import { useMemo, useRef, useState } from 'react';
import { useShell, type MenuEntry } from '../state/shell';
import { useRegistry, useRuntime } from '../state/registry';
import {
  createChapter,
  createNewDocument,
  focusBlock,
  libraryMutationsEnabled,
  locateLibrary,
  openBlockMenu,
  openChapterMenu,
  openLibrary,
  openLibraryMenu,
  openNewFolderDialog,
  openPath,
  openVaultFolderMenu,
  refreshLibrary,
  removeRecentLibrary,
  renameChapter,
  revealLibraryPath,
  switchLibrary,
} from '../actions';
import {
  anchorIsWarning,
  anchorQuote,
  anchorState,
  blockTitle,
  buildChapterTrees,
  incomingBranch,
  incomingReferenceBranches,
  type BlockNode,
} from '../lib/tree';
import { recoveryStatusLabel } from '../lib/recovery';
import { shortcutHint } from '../../../shared/shortcuts';
import { markdownTitleSuffix } from '../lib/library-rows';
import { editingEnabledFor, READ_MODE_TITLE } from '../lib/editability';
import { documentHealthBadgeLabel } from '../lib/document-health-sections';
import { sidebarDepthIndent, sidebarTreeIndent } from '../lib/sidebar-rows';
import { useDocumentHealthReport } from './useDocumentHealth';
import { HealthSection } from './HealthSection';
import { SearchSection } from './SearchSection';
import { BreaksSection } from './BreaksSection';
import type { DocumentRuntime } from '../state/runtime';
import type {
  LibraryDocumentNode,
  LibraryFolderNode,
  LibraryTreeNode,
  SidebarTab,
} from '../../../shared/api';
import { isMarkdownPath } from '../../../shared/markdown';

const SIDEBAR_TABS: ReadonlyArray<{ id: SidebarTab; label: string }> = [
  { id: 'library', label: 'Library' },
  { id: 'outline', label: 'Outline' },
  { id: 'health', label: 'Health' },
  { id: 'search', label: 'Search' },
  { id: 'breaks', label: 'Breaks' },
];

/**
 * The 48 px activity bar (S1). It is the sidebar card's leading column and is
 * rendered in both states, so the section icons, the collapse control, and the
 * Settings gear never move across a collapse: only the content column (and, in
 * the expanded card, the full-width Settings footer) is added or removed.
 *
 * Library/Outline/Health/Search are a vertical `tablist` (roving tabindex,
 * Up/Down/Home/End, automatic activation) that keeps the `data-sidebar-tab`
 * hooks and the `sidebarTab` store key. Health is a **section** in S2: its icon
 * carries the square needs-repair counter and the list lives in the sidebar.
 * Search is the find browsing view (fourth icon): it replaces the Outline while
 * active and returns to the section it came from on close.
 * Settings is the bar's last item (collapsed) or the card footer (expanded).
 */
function ActivityBar({
  collapsed,
  onExpand,
  onCollapse,
}: {
  collapsed: boolean;
  onExpand: () => void;
  onCollapse: () => void;
}): JSX.Element {
  const sidebarTab = useShell((state) => state.sidebarTab);
  const setSidebarTab = useShell((state) => state.setSidebarTab);
  const openDialog = useShell((state) => state.openDialog);
  const activePath = useShell((state) => state.activeTab);
  const { runtime } = useRuntime(activePath);
  const health = useDocumentHealthReport(runtime);
  const needsRepair = health?.counts.needsRepair ?? 0;
  const refs = useRef<Record<SidebarTab, HTMLButtonElement | null>>({
    library: null,
    outline: null,
    health: null,
    search: null,
    breaks: null,
  });

  const activate = (id: SidebarTab): void => {
    setSidebarTab(id);
    // A section click is also how the collapsed bar opens its content.
    if (collapsed) onExpand();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const index = SIDEBAR_TABS.findIndex((tab) => tab.id === sidebarTab);
    let next: SidebarTab | null = null;
    if (event.key === 'ArrowDown') {
      next = SIDEBAR_TABS[(index + 1) % SIDEBAR_TABS.length]?.id ?? null;
    } else if (event.key === 'ArrowUp') {
      next =
        SIDEBAR_TABS[(index - 1 + SIDEBAR_TABS.length) % SIDEBAR_TABS.length]?.id ?? null;
    } else if (event.key === 'Home') {
      next = SIDEBAR_TABS[0]?.id ?? null;
    } else if (event.key === 'End') {
      next = SIDEBAR_TABS.at(-1)?.id ?? null;
    }
    if (next === null) return;
    event.preventDefault();
    setSidebarTab(next);
    refs.current[next]?.focus();
  };

  return (
    <div
      className="nf-activity-bar"
      data-activity-bar="true"
      data-collapsed={collapsed}
    >
      <button
        type="button"
        className="nf-activity-button nf-activity-toggle"
        data-sidebar-toggle="true"
        {...(collapsed ? { 'data-sidebar-expand': 'true' } : {})}
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-expanded={!collapsed}
        aria-controls="nf-sidebar"
        title={`${collapsed ? 'Expand' : 'Collapse'} sidebar (${shortcutHint('toggle-sidebar')})`}
        onClick={collapsed ? onExpand : onCollapse}
      >
        {collapsed ? (
          <PanelLeftOpen size={17} strokeWidth={1.5} className="nf-activity-icon" aria-hidden="true" />
        ) : (
          <PanelLeftClose size={17} strokeWidth={1.5} className="nf-activity-icon" aria-hidden="true" />
        )}
      </button>
      <div
        className="nf-activity-sections"
        role="tablist"
        aria-label="Sidebar views"
        aria-orientation="vertical"
        data-sidebar-tabs="true"
        onKeyDown={onKeyDown}
      >
        {SIDEBAR_TABS.map((tab) => {
          const active = sidebarTab === tab.id;
          const Icon =
            tab.id === 'library'
              ? Library
              : tab.id === 'outline'
                ? ListTree
                : tab.id === 'search'
                  ? Search
                  : tab.id === 'breaks'
                    ? SeparatorHorizontal
                    : Activity;
          return (
            <button
              key={tab.id}
              ref={(element) => {
                refs.current[tab.id] = element;
              }}
              type="button"
              role="tab"
              id={`nf-sidebar-tab-${tab.id}`}
              className="nf-activity-button nf-activity-section"
              data-sidebar-tab={tab.id}
              data-active={active}
              aria-selected={active}
              aria-controls="nf-sidebar-panel"
              aria-label={tab.label}
              title={tab.label}
              tabIndex={active ? 0 : -1}
              onClick={() => activate(tab.id)}
            >
              <Icon
                size={17}
                strokeWidth={active ? 1.9 : 1.5}
                className="nf-activity-icon"
                aria-hidden="true"
              />
              {tab.id === 'health' && needsRepair > 0 ? (
                // A status dot, not a counter (design §8): nothing at zero, and
                // the count stays in the label and the tooltip.
                <span
                  className="nf-activity-dot"
                  data-health-badge={needsRepair}
                  role="status"
                  aria-label={documentHealthBadgeLabel(needsRepair)}
                  title={documentHealthBadgeLabel(needsRepair)}
                />
              ) : null}
            </button>
          );
        })}
      </div>
      <div className="nf-activity-spacer" />
      {/* The bar's own Settings group exists only while collapsed (Part A): the
          expanded card owns the full-width footer and must never show two. */}
      {collapsed ? (
        <div className="nf-activity-foot" data-activity-foot="true">
          <button
            type="button"
            className="nf-activity-button"
            data-activity-settings="true"
            aria-label="Settings"
            title={`Settings (${shortcutHint('settings')})`}
            onClick={() => openDialog({ kind: 'settings' })}
          >
            <Settings size={17} strokeWidth={1.5} className="nf-activity-icon" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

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

function LibraryDocumentRow({
  node,
  depth,
  isOpen,
  isActive,
}: {
  node: LibraryDocumentNode;
  depth: number;
  isOpen: boolean;
  isActive: boolean;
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
}: {
  node: LibraryFolderNode;
  depth: number;
  expandedKeys: ReadonlySet<string>;
  onToggle: (relativePath: string) => void;
  isOpen: (path: string) => boolean;
  activeTab: string | null;
}): JSX.Element {
  const expanded = expandedKeys.has(node.relativePath);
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
        style={{ paddingInlineStart: sidebarTreeIndent(depth) }}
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
              />
            ) : (
              <LibraryDocumentRow
                key={child.path}
                node={child}
                depth={depth + 1}
                isOpen={isOpen(child.path)}
                isActive={activeTab === child.path}
              />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

function LibrarySection(): JSX.Element {
  const library = useShell((state) => state.library);
  const tabs = useShell((state) => state.tabs);
  const activeTab = useShell((state) => state.activeTab);
  const openDialog = useShell((state) => state.openDialog);
  const expanded = useShell((state) => state.expandedLibraryFolders);
  const toggleLibraryFolder = useShell((state) => state.toggleLibraryFolder);
  const [query, setQuery] = useState('');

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
          {/* Plan #8: the header refresh is the same action as the switcher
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
          <div className="nf-library-list" role="tree" aria-label="Library files">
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
                  />
                ) : (
                  <LibraryDocumentRow
                    key={node.path}
                    node={node}
                    depth={1}
                    isOpen={isOpen(node.path)}
                    isActive={activeTab === node.path}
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

interface RenameTarget {
  kind: 'chapter' | 'block';
  id: string;
  value: string;
}

/** Shared inline rename state, threaded through the outline tree rows. */
interface RenameControls {
  renaming: RenameTarget | null;
  setRenaming: (target: RenameTarget | null) => void;
  commitRename: () => void;
}

/**
 * The one inline rename field, used by chapters and blocks. Enter commits,
 * Escape cancels, blur commits (the long-standing outline behavior); clicks
 * inside the field never re-trigger the row's rename/double-click handlers.
 */
function InlineRenameInput({
  value,
  ariaLabel,
  onChange,
  onCommit,
  onCancel,
}: {
  value: string;
  ariaLabel: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}): JSX.Element {
  return (
    <input
      className="nf-tree-rename"
      autoFocus
      value={value}
      aria-label={ariaLabel}
      data-tree-rename={ariaLabel}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onCommit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          onCommit();
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          onCancel();
        }
      }}
    />
  );
}

interface AnchorRowInfo {
  anchorId: string;
  quote: string;
  state: ReturnType<typeof anchorState>;
  warning: boolean;
  count: number;
  first: boolean;
  last: boolean;
}

interface AnchorGroup {
  anchorId: string;
  quote: string;
  state: ReturnType<typeof anchorState>;
  warning: boolean;
  nodes: BlockNode[];
}

/**
 * Group anchored siblings by anchor in outline order. `directChildIds` already
 * returns anchored primary children before direct ones, so first-seen order is
 * the D3 order shared with the callout lane.
 */
function groupAnchoredChildren(
  runtime: DocumentRuntime,
  children: readonly BlockNode[],
): AnchorGroup[] {
  const groups: AnchorGroup[] = [];
  for (const child of children) {
    if (child.anchorId === null) continue;
    let group = groups.find((candidate) => candidate.anchorId === child.anchorId);
    if (group === undefined) {
      const state = anchorState(runtime.anchorIndex, child.anchorId);
      group = {
        anchorId: child.anchorId,
        quote: anchorQuote(runtime.document, child.anchorId),
        state,
        warning: anchorIsWarning(state),
        nodes: [],
      };
      groups.push(group);
    }
    group.nodes.push(child);
  }
  return groups;
}

function BlockTreeItem({
  runtime,
  node,
  onRename,
  rename,
  anchor,
}: {
  runtime: DocumentRuntime;
  node: BlockNode;
  onRename: (target: RenameTarget) => void;
  rename: RenameControls;
  anchor?: AnchorRowInfo;
}): JSX.Element {
  const block = runtime.document.blocks[node.id];
  const title = blockTitle(block);
  const children = node.children;
  const selected = runtime.selectedBlockId === node.id;
  const anchorSelected = anchor !== undefined && runtime.selectedAnchor?.branchId === node.branchId;
  const hasChildren = children.length > 0;
  const anchorGroups = groupAnchoredChildren(runtime, children);
  const directChildren = children.filter((child) => child.anchorId === null);
  const anchorIds = [...new Set(anchorGroups.map((group) => group.anchorId))];
  const warningCount = anchorGroups.filter((group) => group.warning).length;
  const incomingReferences = incomingReferenceBranches(runtime.document, node.id);

  return (
    <TreeItem
      id={node.id}
      textValue={anchor === undefined ? title : `↳ “${anchor.quote || 'anchor'}” ${title}`}
      className="nf-tree-item"
    >
      <TreeItemContent>
        {({ level, hasChildItems, isExpanded }) => (
          <div
            className={anchor === undefined ? 'nf-tree-row' : 'nf-tree-row nf-tree-anchor-row'}
            data-block-id={node.id}
            data-selected={selected}
            {...(anchor === undefined
              ? {}
              : {
                  'data-anchor-id': anchor.anchorId,
                  'data-anchor-group': anchor.anchorId,
                  'data-anchor-first': anchor.first ? 'true' : 'false',
                  'data-anchor-last': anchor.last ? 'true' : 'false',
                  'data-anchor-selected': anchorSelected ? 'true' : 'false',
                  'data-anchor-state': anchor.state,
                  'data-branch-id': node.branchId ?? '',
                })}
            style={{ paddingInlineStart: sidebarDepthIndent(level) }}
            onDoubleClick={(event) => {
              event.preventDefault();
              onRename({ kind: 'block', id: node.id, value: block?.label ?? '' });
            }}
            onKeyDown={(event) => {
              if (event.key === 'F2') {
                event.preventDefault();
                onRename({ kind: 'block', id: node.id, value: block?.label ?? '' });
              }
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              openBlockMenu(node.id, { x: event.clientX, y: event.clientY });
            }}
          >
            {hasChildItems ? (
              <Button slot="chevron" className="nf-tree-chevron" aria-label={isExpanded ? 'Collapse' : 'Expand'}>
                <ChevronRight size={12} strokeWidth={1.5} className={isExpanded ? 'nf-chevron-open' : ''} aria-hidden="true" />
              </Button>
            ) : (
              <span className="nf-tree-chevron-spacer" aria-hidden="true" />
            )}
            {anchor === undefined ? (
              <span className="nf-tree-bullet" data-child={!node.topLevel} aria-hidden="true" />
            ) : (
              <span className="nf-tree-anchor-prefix" title={`Anchor: “${anchor.quote || 'anchor'}”`}>
                <span className="nf-tree-anchor-arrow" aria-hidden="true">
                  ↳
                </span>{' '}
                <span className="nf-tree-anchor-quote">“{anchor.quote || 'anchor'}”</span>
              </span>
            )}
            {rename.renaming?.kind === 'block' && rename.renaming.id === node.id ? (
              <InlineRenameInput
                value={rename.renaming.value}
                ariaLabel={anchor === undefined ? 'Block label' : 'Anchored block label'}
                onChange={(value) =>
                  rename.setRenaming({ kind: 'block', id: node.id, value })
                }
                onCommit={rename.commitRename}
                onCancel={() => rename.setRenaming(null)}
              />
            ) : (
              <span className="nf-tree-label" title={title}>
                {title}
              </span>
            )}
            {anchor !== undefined && anchor.count > 1 ? (
              <span
                className="nf-tree-count nf-tree-anchor-branches"
                data-anchor-branch-count={anchor.count}
                title={`${anchor.count} branches from “${anchor.quote || 'anchor'}”`}
              >
                {anchor.count}
              </span>
            ) : null}
            {anchor !== undefined && anchor.warning ? (
              <span
                className="nf-tree-anchor-warning"
                data-anchor-warning={anchor.state}
                title={anchor.state === 'ambiguous' ? 'Ambiguous anchor' : 'Lost anchor'}
              >
                <TriangleAlert size={10} strokeWidth={1.5} aria-hidden="true" />
              </span>
            ) : null}
            {anchorIds.length > 0 ? (
              <span
                className="nf-tree-anchor-count"
                data-anchor-count={anchorIds.length}
                title={`${anchorIds.length} anchors`}
                aria-label={`${anchorIds.length} anchors`}
              >
                <Anchor size={10} strokeWidth={1.5} aria-hidden="true" />
                <span>{anchorIds.length}</span>
              </span>
            ) : null}
            {incomingReferences.length > 0 ? (
              <button
                type="button"
                className="nf-tree-shared"
                data-shared-count={incomingReferences.length}
                aria-label={`Shared: referenced by ${incomingReferences.length} ${
                  incomingReferences.length === 1 ? 'block' : 'blocks'
                }`}
                title={incomingReferences
                  .map((branch) => blockTitle(runtime.document.blocks[branch.source.blockId]))
                  .join(' · ')}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const first = incomingReferences[0];
                  if (first !== undefined) {
                    focusBlock(runtime.packagePath, first.source.blockId);
                  }
                }}
              >
                Shared · {incomingReferences.length}
              </button>
            ) : null}
            {warningCount > 0 ? (
              <span
                className="nf-tree-anchor-warning"
                data-anchor-warning-count={warningCount}
                title={
                  warningCount === 1
                    ? 'One anchor cannot be resolved'
                    : `${warningCount} anchors cannot be resolved`
                }
                aria-label={`${warningCount} anchors cannot be resolved`}
              >
                <TriangleAlert size={10} strokeWidth={1.5} aria-hidden="true" />
                <span>{warningCount}</span>
              </span>
            ) : null}
            {anchor === undefined && hasChildren ? (
              <span className="nf-tree-count" aria-hidden="true">
                {children.length}
              </span>
            ) : null}
          </div>
        )}
      </TreeItemContent>
      {anchorGroups.flatMap((group) =>
        group.nodes.map((child, index) => (
          <BlockTreeItem
            key={child.id}
            runtime={runtime}
            node={child}
            onRename={onRename}
            rename={rename}
            anchor={{
              anchorId: group.anchorId,
              quote: group.quote,
              state: group.state,
              warning: group.warning,
              count: group.nodes.length,
              first: index === 0,
              last: index === group.nodes.length - 1,
            }}
          />
        )),
      )}
      {directChildren.map((child) => (
        <BlockTreeItem
          key={child.id}
          runtime={runtime}
          node={child}
          onRename={onRename}
          rename={rename}
        />
      ))}
    </TreeItem>
  );
}

function TopicSection(): JSX.Element {
  const activePath = useShell((state) => state.activeTab);
  const { runtime } = useRuntime(activePath);
  useRegistry();
  const collapsedTopics = useShell((state) => state.collapsedTopics);
  const setCollapsedTopics = useShell((state) => state.setCollapsedTopics);
  // Reactive form of the global editability helper: mode/layout changes must
  // re-enable or disable the shell controls without remounting the sidebar.
  const editingEnabled = useShell((state) =>
    activePath === null ? false : editingEnabledFor(runtime, state.viewByDoc[activePath]),
  );
  const [renaming, setRenaming] = useState<RenameTarget | null>(null);
  const markdownActive = activePath !== null && isMarkdownPath(activePath);

  const chapters = useMemo(
    () => (runtime === null ? [] : buildChapterTrees(runtime.document)),
    [runtime?.document, runtime?.version],
  );

  if (runtime === null || activePath === null) {
    return (
      <section className="nf-sidebar-section nf-topics-section" aria-label="Outline">
        <div className="nf-section-head">
          <span className="nf-section-title">Outline</span>
        </div>
        <p className="nf-empty-line" data-outline-empty="true">
          {markdownActive
            ? 'A Markdown file has no outline.'
            : activePath === null
              ? 'Open a note to see its outline.'
              : 'Note unavailable.'}
        </p>
      </section>
    );
  }

  const expandable = new Set<string>();
  for (const chapter of chapters) {
    if (chapter.blocks.length > 0) expandable.add(chapter.id);
    const walk = (nodes: BlockNode[]): void => {
      for (const node of nodes) {
        if (node.children.length > 0) expandable.add(node.id);
        walk(node.children);
      }
    };
    walk(chapter.blocks);
  }
  const collapsedChapters = new Set(collapsedTopics[activePath] ?? []);
  const expandedKeys = new Set<string>();
  for (const id of expandable) {
    if (collapsedChapters.has(id) || runtime.collapsed.has(id)) continue;
    expandedKeys.add(id);
  }

  const onExpandedChange = (keys: Set<React.Key> | 'all'): void => {
    const next = keys === 'all' ? new Set(expandable) : new Set([...keys].map(String));
    const nextCollapsedChapters = chapters
      .filter((chapter) => chapter.blocks.length > 0 && !next.has(chapter.id))
      .map((chapter) => chapter.id);
    setCollapsedTopics(activePath, nextCollapsedChapters);
    const toggleBlock = (nodes: BlockNode[]): void => {
      for (const node of nodes) {
        if (node.children.length > 0) {
          const shouldCollapse = !next.has(node.id);
          if (runtime.collapsed.has(node.id) !== shouldCollapse) {
            void runtime.toggleCollapse(node.id);
          }
        }
        toggleBlock(node.children);
      }
    };
    for (const chapter of chapters) toggleBlock(chapter.blocks);
  };

  const onSelectionChange = (keys: Selection): void => {
    if (keys === 'all') return;
    for (const key of keys) {
      const id = String(key);
      const block = runtime.document.blocks[id];
      if (block === undefined) continue;
      const incoming = incomingBranch(runtime.document, id);
      focusBlock(activePath, id);
      const anchorId = incoming?.source.anchorId;
      if (incoming !== undefined && anchorId !== undefined) {
        // The row targets an anchored callout: keep the branch selected and
        // highlight its quote/anchor on the source block. The explicit block
        // selection clears any previous anchor; selectAnchor then installs
        // this row's anchor and holds it through the focus-driven canvas sync.
        runtime.selectBlock(id);
        runtime.selectAnchor(incoming.source.blockId, anchorId, incoming.id);
      }
    }
  };

  const beginRename = (target: RenameTarget): void => {
    if (!editingEnabled) return;
    setRenaming(target);
  };

  const commitRename = (): void => {
    if (renaming === null) return;
    // A rename input that was open when the mode switched must not commit into
    // the document from Read.
    if (!editingEnabled) {
      setRenaming(null);
      return;
    }
    if (renaming.kind === 'chapter') {
      void renameChapter(renaming.id, renaming.value);
    } else {
      const value = renaming.value.trim();
      void runtime.applyStructural({
        type: 'block.rename',
        blockId: renaming.id,
        label: value.length === 0 ? null : value,
      });
    }
    setRenaming(null);
  };

  // One rename channel for both row kinds: the chapter row and every block row
  // render the same inline field when their target is current.
  const rename: RenameControls = { renaming, setRenaming, commitRename };

  return (
    <section className="nf-sidebar-section nf-topics-section" aria-label="Outline">
      <div className="nf-section-head">
        <span className="nf-section-title">Outline</span>
        <button
          type="button"
          className="nf-icon-button"
          disabled={!editingEnabled}
          aria-label={editingEnabled ? 'Add chapter' : `Add chapter — ${READ_MODE_TITLE}`}
          title={editingEnabled ? 'Add chapter' : READ_MODE_TITLE}
          onClick={() => {
            void createChapter();
          }}
        >
          <Plus size={13} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
      {chapters.length === 0 ? (
        <p className="nf-empty-line">No blocks yet.</p>
      ) : (
        <Tree
          aria-label="Document topics"
          className="nf-tree"
          selectionMode="single"
          selectedKeys={runtime.selectedBlockId === null ? new Set() : new Set([runtime.selectedBlockId])}
          onSelectionChange={onSelectionChange}
          expandedKeys={expandedKeys}
          onExpandedChange={onExpandedChange}
        >
          {chapters.map((chapter) => (
            <TreeItem key={chapter.id} id={chapter.id} textValue={chapter.title} className="nf-tree-item">
              <TreeItemContent>
                {({ level, hasChildItems, isExpanded }) => (
                  <div
                    className="nf-tree-row nf-tree-chapter-row"
                    style={{ paddingInlineStart: sidebarDepthIndent(level) }}
                    onDoubleClick={() =>
                      beginRename({ kind: 'chapter', id: chapter.id, value: chapter.title })
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'F2') {
                        event.preventDefault();
                        beginRename({ kind: 'chapter', id: chapter.id, value: chapter.title });
                      }
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      openChapterMenu(chapter.id, { x: event.clientX, y: event.clientY });
                    }}
                  >
                    {hasChildItems ? (
                      <Button slot="chevron" className="nf-tree-chevron" aria-label={isExpanded ? 'Collapse chapter' : 'Expand chapter'}>
                        <ChevronRight
                          size={12}
                          strokeWidth={1.5}
                          className={isExpanded ? 'nf-chevron-open' : ''}
                          aria-hidden="true"
                        />
                      </Button>
                    ) : (
                      <span className="nf-tree-chevron-spacer" aria-hidden="true" />
                    )}
                    <BookOpen size={13} strokeWidth={1.5} className="nf-tree-icon" aria-hidden="true" />
                    {renaming?.kind === 'chapter' && renaming.id === chapter.id ? (
                      <InlineRenameInput
                        value={renaming.value}
                        ariaLabel="Chapter title"
                        onChange={(value) =>
                          setRenaming({ kind: 'chapter', id: chapter.id, value })
                        }
                        onCommit={commitRename}
                        onCancel={() => setRenaming(null)}
                      />
                    ) : (
                      <span className="nf-tree-label">{chapter.title}</span>
                    )}
                    <span className="nf-tree-count">{chapter.blocks.length}</span>
                  </div>
                )}
              </TreeItemContent>
              {chapter.blocks.map((block) => (
                <BlockTreeItem
                  key={block.id}
                  runtime={runtime}
                  node={block}
                  onRename={beginRename}
                  rename={rename}
                />
              ))}
            </TreeItem>
          ))}
        </Tree>
      )}
      <div className="nf-section-foot">
        <button
          type="button"
          className="nf-text-button"
          disabled={!editingEnabled}
          aria-label={editingEnabled ? 'Add block' : `Add block — ${READ_MODE_TITLE}`}
          title={editingEnabled ? 'Add block' : READ_MODE_TITLE}
          onClick={() => {
            const chapterId = runtime.document.chapters.at(-1)?.id;
            if (chapterId !== undefined) void runtime.addTopLevel(chapterId);
          }}
        >
          <Plus size={12} strokeWidth={1.5} aria-hidden="true" /> Add block
        </button>
      </div>
    </section>
  );
}

/**
 * The Sidebar is a persistent column with a 48 px activity bar on its leading
 * edge (S1). The bar renders in both states — the expand/collapse chevron and
 * the Library/Outline/Health tablist — so nothing in it moves when the sidebar
 * collapses. Collapsed, the card is exactly the bar (48 px) with its own
 * Settings group behind a divider; expanded, the bar is followed by the search
 * header and the active section, and the card closes with one **full-width**
 * Settings footer (1 px divider, gear + label). `⌘\` toggles the content and the
 * Toolbar shifts with it.
 */
export function Sidebar({
  collapsed = false,
  onExpand,
}: {
  collapsed?: boolean;
  onExpand?: () => void;
} = {}): JSX.Element {
  const openPalette = useShell((state) => state.setPaletteOpen);
  const openDialog = useShell((state) => state.openDialog);
  const sidebarTab = useShell((state) => state.sidebarTab);
  const collapseSidebar = (): void => useShell.getState().setSidebarCollapsed(true);
  const expandSidebar = (): void => {
    if (onExpand !== undefined) onExpand();
    else useShell.getState().setSidebarCollapsed(false);
  };

  const bar = (
    <ActivityBar collapsed={collapsed} onExpand={expandSidebar} onCollapse={collapseSidebar} />
  );

  if (collapsed) {
    return (
      <aside
        className="nf-sidebar nf-sidebar-rail"
        id="nf-sidebar"
        aria-label="Sidebar"
        data-collapsed="true"
      >
        <div className="nf-sidebar-main">{bar}</div>
      </aside>
    );
  }

  return (
    <aside className="nf-sidebar" id="nf-sidebar" aria-label="Sidebar" data-collapsed="false">
      <div className="nf-sidebar-main">
        {bar}
        <div className="nf-sidebar-content" data-sidebar-content="true">
          <div className="nf-sidebar-head">
            <button
              type="button"
              className="nf-sidebar-search"
              aria-label={`Command palette (${shortcutHint('command-palette')})`}
              title={`Command palette (${shortcutHint('command-palette')})`}
              onClick={() => openPalette(true)}
            >
              <Search size={13} strokeWidth={1.5} aria-hidden="true" />
              <span className="nf-sidebar-palette-spacer" aria-hidden="true" />
              <kbd>{shortcutHint('command-palette')}</kbd>
            </button>
          </div>
          <div
            className="nf-sidebar-scroll"
            id="nf-sidebar-panel"
            role="tabpanel"
            aria-labelledby={`nf-sidebar-tab-${sidebarTab}`}
            data-sidebar-panel={sidebarTab}
          >
            {sidebarTab === 'library' ? (
              <LibrarySection />
            ) : sidebarTab === 'outline' ? (
              <TopicSection />
            ) : sidebarTab === 'search' ? (
              <SearchSection />
            ) : sidebarTab === 'breaks' ? (
              <BreaksSection />
            ) : (
              <HealthSection />
            )}
          </div>
        </div>
      </div>
      <div className="nf-sidebar-foot" data-sidebar-foot="true">
        <button
          type="button"
          className="nf-sidebar-settings"
          data-sidebar-settings="true"
          aria-label="Settings"
          title={`Settings (${shortcutHint('settings')})`}
          onClick={() => openDialog({ kind: 'settings' })}
        >
          <span className="nf-sidebar-settings-icon">
            <Settings size={17} strokeWidth={1.5} aria-hidden="true" />
          </span>
          <span>Settings</span>
        </button>
      </div>
    </aside>
  );
}
