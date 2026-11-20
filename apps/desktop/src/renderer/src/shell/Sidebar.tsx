import { Activity, Library, ListTree, PanelLeftClose, PanelLeftOpen, Search, SeparatorHorizontal, Settings } from 'lucide-react';
import { useRef } from 'react';
import { useShell } from '../state/shell';
import { useRuntime } from '../state/registry';
import { shortcutHint } from '../../../shared/shortcuts';
import { documentHealthBadgeLabel } from '../lib/document-health-sections';
import { useDocumentHealthReport } from './useDocumentHealth';
import { HealthSection } from './HealthSection';
import { LibrarySection } from './LibrarySection.js';
import { TopicSection } from './OutlineSection.js';
import { SearchSection } from './SearchSection';
import { BreaksSection } from './BreaksSection';
import type { SidebarTab } from '../../../shared/api';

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
