import { useState } from 'react';
import type { SettingsPageId } from '../settings-pages';
import { shortcutsForList, type ShortcutListGroup } from '../../../../shared/shortcuts';

/** Editor settings page: shortcuts and editing copy (R-08b1). */

const SHORTCUT_GROUPS = shortcutsForList();

function filterShortcuts(query: string): ShortcutListGroup[] {
  const normalized = query.trim().toLowerCase();
  return SHORTCUT_GROUPS.map((group) => ({
    group: group.group,
    rows: group.rows.filter(
      (row) =>
        normalized.length === 0 ||
        row.label.toLowerCase().includes(normalized) ||
        row.keys.toLowerCase().includes(normalized) ||
        (row.note ?? '').toLowerCase().includes(normalized),
    ),
  })).filter((group) => group.rows.length > 0);
}

export function EditorSettingsPage({ initialPage }: { initialPage: SettingsPageId }): JSX.Element {
  const [shortcutQuery, setShortcutQuery] = useState('');
  const shortcutGroups = filterShortcuts(shortcutQuery);
  return (
    <>
                  <h3 className="nf-settings-page-title">Editor</h3>
                  <section className="nf-settings-section" data-shortcuts-section="true">
                    <h4 className="nf-settings-section-title">Keyboard shortcuts</h4>
                    <div className="nf-shortcut-search">
                      <input
                        className="nf-input"
                        type="text"
                        value={shortcutQuery}
                        placeholder="Search by name or shortcut"
                        aria-label="Search keyboard shortcuts"
                        data-shortcut-search="true"
                        autoFocus={initialPage === 'editor'}
                        onChange={(event) => setShortcutQuery(event.target.value)}
                        onKeyDown={(event) => {
                          // Escape clears the query first. Only an empty field
                          // lets the modal overlay close Settings.
                          if (event.key !== 'Escape' || shortcutQuery.length === 0) return;
                          event.preventDefault();
                          event.stopPropagation();
                          setShortcutQuery('');
                        }}
                      />
                      {shortcutQuery.length === 0 ? null : (
                        <button
                          type="button"
                          className="nf-button nf-button-quiet"
                          data-shortcut-clear="true"
                          onClick={() => setShortcutQuery('')}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {shortcutGroups.length === 0 ? (
                      <p className="nf-shortcut-empty" data-shortcuts-empty="true">
                        No shortcuts match “{shortcutQuery.trim()}”.{' '}
                        <button
                          type="button"
                          className="nf-button nf-button-quiet"
                          data-shortcuts-empty-clear="true"
                          onClick={() => setShortcutQuery('')}
                        >
                          Clear search
                        </button>
                      </p>
                    ) : (
                      shortcutGroups.map((group) => (
                        <div
                          key={group.group}
                          className="nf-shortcut-group"
                          data-shortcut-group={group.group}
                        >
                          <h5 className="nf-shortcut-group-title">{group.group}</h5>
                          <dl className="nf-shortcut-list">
                            {group.rows.map((row) => (
                              <div
                                key={`${group.group}-${row.id}`}
                                className="nf-shortcut-row"
                                data-shortcut-row="true"
                                data-shortcut-id={row.id}
                              >
                                <dt>{row.label}</dt>
                                <dd>
                                  <kbd>{row.keys}</kbd>
                                  {row.note === undefined ? null : (
                                    <span className="nf-shortcut-note">{row.note}</span>
                                  )}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      ))
                    )}
                    <p className="nf-settings-help" data-shortcuts-help="true">
                      Shortcuts are fixed.
                    </p>
                  </section>
                  <section className="nf-settings-section">
                    <h4 className="nf-settings-section-title">Saving</h4>
                    <p className="nf-settings-help">Saves automatically. ⌘S saves now.</p>
                  </section>
    </>
  );
}
