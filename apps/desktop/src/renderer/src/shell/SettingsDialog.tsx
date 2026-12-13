import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { shortcutHint } from '../../../shared/shortcuts';
import { useShell } from '../state/shell';
import { useSettingsStore } from '../state/settings';
import { useRuntime } from '../state/registry';
import { Details } from './Details';
import { usePageSettingsController } from '../settings/usePageSettingsController';
import { useContinuousSettingsController } from '../settings/useContinuousSettingsController';
import { ContinuousSettingsPage } from '../settings/ContinuousSettings';
import { ContinuousSettingsPreview } from '../settings/ContinuousSettingsPreview';
import { PageSettingsPreview } from '../settings/PageSettingsPreview';
import { PageSettingsPage } from '../settings/pages/PageSettingsPage';
import { EditorSettingsPage } from '../settings/pages/EditorSettingsPage';
import { DataSettingsPage } from '../settings/pages/DataSettingsPage';
import { AppearanceSettingsPage } from '../settings/AppearanceSettings';
import { AppearanceSettingsPreview } from '../settings/AppearanceSettingsPreview';
import { ExportSettingsPage } from '../settings/ExportSettings';
import type { SettingsPageId } from '../settings/settings-pages';

interface NavItem {
  id: SettingsPageId;
  label: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

/**
 * Batch A Settings IA. Appearance, Export defaults, and the document-settings
 * map recovery are deliberately absent: a page is shown only when it has a real
 * control or real information. No disabled "coming soon" rows exist.
 */
const NAV_GROUPS: NavGroup[] = [
  {
    label: 'App',
    items: [
      { id: 'general', label: 'General' },
      { id: 'appearance', label: 'Appearance' },
      { id: 'continuous', label: 'Continuous' },
    ],
  },
  {
    label: 'Document',
    items: [{ id: 'page', label: 'Page' }],
  },
  {
    label: 'Workflow',
    items: [
      { id: 'editor', label: 'Editor' },
      { id: 'export', label: 'Export' },
    ],
  },
  {
    label: 'Data',
    items: [{ id: 'data', label: 'Data & About' }],
  },
];

const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

/**
 * Settings shell with instant save (Batch A).
 *
 * There is no draft/Apply/Cancel model: every real change writes immediately
 * (sliders are debounced) and the footer reflects the actual write. Scope is a
 * layer selector only; switching it never writes. A Page value equal to the
 * global value removes the per-document override instead of storing a no-op.
 */
export function SettingsDialog({
  onClose,
  initialPage = 'general',
}: {
  onClose: () => void;
  /**
   * Page to open on. ⌘, and the palette land on General; the Help → Keyboard
   * shortcuts command targets Editor, and the Page toolbar can target Page.
   */
  initialPage?: SettingsPageId;
}): JSX.Element {
  const packagePath = useShell((state) => state.activeTab);
  const library = useShell((state) => state.library);
  const { runtime } = useRuntime(packagePath);
  const documentAvailable = packagePath !== null && runtime !== null;
  const documentId = runtime?.document.id ?? null;

  const settingsStatus = useSettingsStore((state) => state.settingsStatus);
  const documentSettingsStatus = useSettingsStore(
    (state) => state.documentSettingsStatus,
  );
  const documentSettingsBackup = useSettingsStore(
    (state) => state.documentSettingsBackup,
  );
  const dismissedWarnings = useSettingsStore((state) => state.dismissedWarnings);
  const saveState = useSettingsStore((state) => state.saveState);
  const pageSettings = usePageSettingsController(
    packagePath,
    documentId,
    documentAvailable,
  );
  const continuousSettings = useContinuousSettingsController();

  const [page, setPage] = useState<SettingsPageId>(initialPage);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [globalResetError, setGlobalResetError] = useState<string | null>(null);
  const [documentRecoveryConfirm, setDocumentRecoveryConfirm] = useState<
    'reset' | 'restore' | null
  >(null);
  const [documentRecoveryBusy, setDocumentRecoveryBusy] = useState(false);
  const [documentRecoveryError, setDocumentRecoveryError] = useState<string | null>(
    null,
  );

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Capture the real trigger before the modal focus scope moves focus. React
  // Aria restores focus for its own dismiss paths; the shell closes Settings by
  // removing the surface, so restore explicitly on unmount too.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  if (
    returnFocusRef.current === null &&
    typeof document !== 'undefined' &&
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== document.body
  ) {
    returnFocusRef.current = document.activeElement;
  }
  useEffect(
    () => () => {
      const target = returnFocusRef.current;
      if (target === null) return;
      // Run after React Aria's modal focus scope restores.
      requestAnimationFrame(() => {
        // Do not steal focus from a surface that opened while Settings closed
        // (for example Settings -> Export PDF…).
        if (document.querySelector('[role="dialog"]') !== null) return;
        if (target.isConnected) target.focus({ preventScroll: true });
      });
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void window.noteforest
      .getSystemInfo()
      .then((info) => {
        if (!cancelled) setAppVersion(info.appVersion);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const pageScope = pageSettings.scope;
  const errorMessage =
    continuousSettings.error ??
    pageSettings.commitError ??
    (saveState.status === 'error' ? saveState.message ?? 'Unknown error.' : null);
  const status =
    errorMessage !== null
      ? 'error'
      : pageSettings.invalid
        ? 'invalid'
        : pageSettings.saving || continuousSettings.saving || saveState.status === 'saving'
          ? 'saving'
          : 'saved';
  const statusText =
    status === 'saved'
      ? 'Saved'
      : status === 'saving'
        ? 'Saving…'
        : status === 'invalid'
          ? 'Not saved — check the highlighted values'
          : 'Couldn’t save —';

  const activePage = NAV_ITEMS.some((item) => item.id === page) ? page : 'page';
  const pageIndex = NAV_ITEMS.findIndex((item) => item.id === activePage);

  const onNavKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    event.preventDefault();
    let nextIndex = pageIndex;
    if (event.key === 'ArrowDown') nextIndex = (pageIndex + 1) % NAV_ITEMS.length;
    else if (event.key === 'ArrowUp') nextIndex = (pageIndex - 1 + NAV_ITEMS.length) % NAV_ITEMS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = NAV_ITEMS.length - 1;
    const next = NAV_ITEMS[nextIndex];
    if (next === undefined) return;
    setPage(next.id);
    requestAnimationFrame(() => {
      document.getElementById(`nf-settings-nav-${next.id}`)?.focus();
    });
  };

  /** Persist a debounced edit before closing, then close. */
  const requestClose = (): void => {
    void pageSettings.flushPending();
    void continuousSettings.flushPending();
    onCloseRef.current();
  };

  const retrySettings = (): void => {
    if (continuousSettings.error !== null) continuousSettings.retry();
    else pageSettings.retry();
  };

  const statusWarning =
    settingsStatus.state === 'corrupt' ||
    settingsStatus.state === 'unreadable' ||
    settingsStatus.state === 'newer';
  const documentStatusWarning =
    documentSettingsStatus.state === 'corrupt' ||
    documentSettingsStatus.state === 'unreadable';
  const globalRecoveryAvailable =
    settingsStatus.state === 'corrupt' || settingsStatus.state === 'unreadable';
  const documentRecoveryAvailable =
    documentSettingsStatus.state === 'corrupt' ||
    documentSettingsStatus.state === 'unreadable';

  const runGlobalReset = async (): Promise<void> => {
    setGlobalResetError(null);
    const result = await useSettingsStore.getState().resetSettingsToDefaults();
    if (!result.ok) setGlobalResetError(result.message);
  };

  const runDocumentRecovery = async (kind: 'reset' | 'restore'): Promise<void> => {
    setDocumentRecoveryBusy(true);
    setDocumentRecoveryError(null);
    try {
      const store = useSettingsStore.getState();
      const result =
        kind === 'reset'
          ? await store.resetDocumentSettings()
          : await store.restoreDocumentSettingsBackup();
      if (!result.ok) {
        setDocumentRecoveryError(result.message);
        return;
      }
      setDocumentRecoveryConfirm(null);
    } finally {
      setDocumentRecoveryBusy(false);
    }
  };


  return (
    <ModalOverlay
      className="nf-overlay"
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <Modal className="nf-settings-modal" data-settings-dialog="true">
        <Dialog className="nf-settings" aria-label="Settings">
          <header className="nf-settings-head">
            <h2 className="nf-settings-heading">Settings</h2>
            <button
              type="button"
              className="nf-icon-button"
              aria-label="Close"
              title="Close (Esc)"
              onClick={requestClose}
            >
              <X size={13} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </header>
          <div className="nf-settings-body">
            <nav
              className="nf-settings-nav"
              aria-label="Settings pages"
              onKeyDown={onNavKeyDown}
            >
              {NAV_GROUPS.map((group) => (
                <div key={group.label} className="nf-settings-nav-group">
                  <span className="nf-settings-nav-label">{group.label}</span>
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      id={`nf-settings-nav-${item.id}`}
                      type="button"
                      className="nf-settings-nav-item"
                      data-settings-nav={item.id}
                      aria-current={activePage === item.id ? 'page' : undefined}
                      onClick={() => setPage(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              ))}
            </nav>
            <section className="nf-settings-pane" aria-label={NAV_ITEMS[pageIndex]?.label ?? 'Settings'}>
              {statusWarning && !dismissedWarnings.global ? (
                <div
                  className="nf-settings-warning"
                  role="alert"
                  data-settings-warning={settingsStatus.state}
                >
                  <p>
                    {settingsStatus.state === 'newer'
                      ? 'These settings come from a newer NoteForest. They are used as they are.'
                      : 'These settings couldn’t be read. The defaults are in use.'}
                  </p>
                  {settingsStatus.message === undefined ? null : (
                    <Details value={settingsStatus.message} />
                  )}
                  {settingsStatus.backupPath === undefined ? null : (
                    <p className="nf-settings-help">
                      A copy of the damaged file is kept at <code>{settingsStatus.backupPath}</code>.
                    </p>
                  )}
                  <div className="nf-dialog-inline-actions">
                    {globalRecoveryAvailable ? (
                      <button
                        type="button"
                        className="nf-button"
                        data-settings-reset="true"
                        onClick={() => void runGlobalReset()}
                      >
                        Reset settings
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="nf-button"
                      data-settings-dismiss-warning="true"
                      onClick={() => useSettingsStore.getState().dismissSettingsWarning('global')}
                    >
                      Dismiss
                    </button>
                  </div>
                  {globalResetError === null ? null : (
                    <p
                      className="nf-settings-help"
                      role="alert"
                      data-settings-recovery-error="true"
                    >
                      {globalResetError}
                    </p>
                  )}
                </div>
              ) : null}
              {documentStatusWarning && !dismissedWarnings.document ? (
                <div
                  className="nf-settings-warning"
                  role="alert"
                  data-document-settings-warning={documentSettingsStatus.state}
                >
                  <p>
                    Note settings couldn’t be read. The defaults are in use until you reset or
                    restore them.
                  </p>
                  {documentSettingsStatus.message === undefined ? null : (
                    <Details value={documentSettingsStatus.message} />
                  )}
                  <div className="nf-dialog-inline-actions">
                    {documentRecoveryAvailable ? (
                      <button
                        type="button"
                        className="nf-button"
                        data-document-settings-reset-banner="true"
                        onClick={() => setPage('data')}
                      >
                        Recover in Data &amp; About
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="nf-button"
                      data-document-settings-dismiss-warning="true"
                      onClick={() =>
                        useSettingsStore.getState().dismissSettingsWarning('document')
                      }
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ) : null}
              {activePage === 'general' ? (
                <>
                  <h3 className="nf-settings-page-title">General</h3>
                  <section className="nf-settings-section">
                    <h4 className="nf-settings-section-title">Saving</h4>
                    <p className="nf-settings-help">
                      Saves automatically. {shortcutHint('save')} saves now.
                    </p>
                  </section>
                  <section className="nf-settings-section">
                    <h4 className="nf-settings-section-title">Shortcuts</h4>
                    <div className="nf-settings-row">
                      <span className="nf-settings-row-label">Keyboard shortcuts</span>
                      <button
                        type="button"
                        className="nf-button"
                        data-settings-open-shortcuts="true"
                        onClick={() => setPage('editor')}
                      >
                        Open shortcut list
                      </button>
                    </div>
                  </section>
                  <section className="nf-settings-section">
                    <h4 className="nf-settings-section-title">About</h4>
                    <p className="nf-settings-help" data-settings-version="true">
                      NoteForest {appVersion ?? '…'}
                    </p>
                  </section>
                </>
              ) : null}

              {activePage === 'appearance' ? <AppearanceSettingsPage /> : null}

              {activePage === 'page' ? (
                <PageSettingsPage controller={pageSettings} documentAvailable={documentAvailable} />
              ) : null}

              {activePage === 'continuous' ? (
                <ContinuousSettingsPage controller={continuousSettings} />
              ) : null}

              {activePage === 'editor' ? <EditorSettingsPage initialPage={initialPage} /> : null}

              {activePage === 'export' ? <ExportSettingsPage /> : null}

              {activePage === 'data' ? (
                <DataSettingsPage
                  library={library}
                  appVersion={appVersion}
                  settingsStatus={settingsStatus}
                  documentSettingsStatus={documentSettingsStatus}
                  documentSettingsBackup={documentSettingsBackup}
                  documentRecoveryConfirm={documentRecoveryConfirm}
                  documentRecoveryBusy={documentRecoveryBusy}
                  documentRecoveryError={documentRecoveryError}
                  globalResetError={globalResetError}
                  setDocumentRecoveryConfirm={setDocumentRecoveryConfirm}
                  setDocumentRecoveryError={setDocumentRecoveryError}
                  runDocumentRecovery={runDocumentRecovery}
                  runGlobalReset={runGlobalReset}
                />
              ) : null}

            </section>
            {activePage === 'page' ? (
              <PageSettingsPreview
                runtime={runtime}
                settings={pageSettings.previewSettings}
                invalid={pageSettings.previewInvalid}
                scopeLabel={
                  pageScope === 'document' ? 'This document' : 'Global default'
                }
              />
            ) : null}
            {activePage === 'continuous' ? (
              <ContinuousSettingsPreview settings={continuousSettings.settings} />
            ) : null}
            {activePage === 'appearance' ? <AppearanceSettingsPreview /> : null}
          </div>
          <footer className="nf-settings-foot">
            <span
              className={`nf-settings-status nf-settings-status-${status}`}
              role="status"
              aria-live="polite"
              data-settings-status={status}
            >
              {statusText}
            </span>
            {errorMessage === null ? null : (
              <>
                <span className="nf-settings-error" role="alert" data-settings-save-error="true">
                  {errorMessage}
                </span>
                <button
                  type="button"
                  className="nf-button"
                  data-settings-retry="true"
                  onClick={retrySettings}
                >
                  Retry
                </button>
              </>
            )}
            <span className="nf-settings-foot-spacer" />
            <button
              type="button"
              className="nf-button nf-button-primary"
              data-settings-done="true"
              onClick={requestClose}
            >
              Done
            </button>
          </footer>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
