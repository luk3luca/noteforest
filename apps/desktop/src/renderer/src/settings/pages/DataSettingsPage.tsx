import { Details } from '../../shell/Details';
import { SETTINGS_SCHEMA_VERSION } from '../../../../shared/settings-file';
import { openLibrary, removeRecentLibrary, revealLibraryPath } from '../../actions';
import { useSettingsStore } from '../../state/settings';
import { useShell } from '../../state/shell';

/** Data & About settings page (R-08b1). All state is owned by the dialog shell. */

function statusLabel(state: 'ok' | 'defaults' | 'corrupt' | 'unreadable' | 'newer'): string {
  switch (state) {
    case 'ok':
      return 'OK';
    case 'defaults':
      return 'Defaults (no file yet)';
    case 'corrupt':
      return 'Can’t read — using defaults';
    case 'unreadable':
      return 'Can’t read — using defaults';
    case 'newer':
      return 'From a newer version';
    default:
      return state;
  }
}

export interface DataSettingsPageProps {
  library: ReturnType<typeof useShell.getState>['library'];
  appVersion: string | null;
  settingsStatus: ReturnType<typeof useSettingsStore.getState>['settingsStatus'];
  documentSettingsStatus: ReturnType<typeof useSettingsStore.getState>['documentSettingsStatus'];
  documentSettingsBackup: ReturnType<typeof useSettingsStore.getState>['documentSettingsBackup'];
  documentRecoveryConfirm: 'reset' | 'restore' | null;
  documentRecoveryBusy: boolean;
  documentRecoveryError: string | null;
  globalResetError: string | null;
  setDocumentRecoveryConfirm: (value: 'reset' | 'restore' | null) => void;
  setDocumentRecoveryError: (value: string | null) => void;
  runDocumentRecovery: (kind: 'reset' | 'restore') => void | Promise<void>;
  runGlobalReset: () => void | Promise<void>;
}

export function DataSettingsPage(props: DataSettingsPageProps): JSX.Element {
  const {
    library, appVersion, settingsStatus, documentSettingsStatus,
    documentSettingsBackup, documentRecoveryConfirm,
    documentRecoveryBusy, documentRecoveryError, globalResetError,
    setDocumentRecoveryConfirm, setDocumentRecoveryError, runDocumentRecovery, runGlobalReset,
  } = props;
  const globalRecoveryAvailable =
    settingsStatus.state === 'corrupt' || settingsStatus.state === 'unreadable';
  const documentRecoveryAvailable =
    documentSettingsStatus.state === 'corrupt' ||
    documentSettingsStatus.state === 'unreadable';
  return (
    <>
                  <h3 className="nf-settings-page-title">Data &amp; About</h3>
                  <section className="nf-settings-section">
                    <h4 className="nf-settings-section-title">Paths</h4>
                    <dl className="nf-settings-list">
                      <div>
                        <dt>Library</dt>
                        <dd data-settings-library-path="true">{library?.libraryPath ?? '—'}</dd>
                      </div>
                      <div>
                        <dt>App data</dt>
                        <dd data-settings-app-data-path="true">{library?.appSupportPath ?? '—'}</dd>
                      </div>
                    </dl>
                    <button
                      type="button"
                      className="nf-button"
                      data-settings-reveal-library="true"
                      onClick={() => void revealLibraryPath()}
                    >
                      Reveal library in Finder
                    </button>
                    <button
                      type="button"
                      className="nf-button"
                      data-settings-reveal-app-data="true"
                      onClick={() => void window.noteforest.revealAppSupport()}
                    >
                      Reveal app data in Finder
                    </button>
                  </section>
                  <section className="nf-settings-section">
                    <h4 className="nf-settings-section-title">Libraries</h4>
                    <p className="nf-settings-help">
                      One library per window. Removing one from the list never deletes files.
                    </p>
                    <div className="nf-library-settings-list" data-settings-library-list="true">
                      {(library?.libraries ?? []).length === 0 ? (
                        <p className="nf-settings-help" data-settings-library-empty="true">
                          No recent libraries.
                        </p>
                      ) : (
                        (library?.libraries ?? []).map((recent) => (
                          <div
                            key={recent.path}
                            className="nf-library-settings-row"
                            data-settings-library-row={recent.path}
                            data-active={recent.active}
                          >
                            <span className="nf-library-settings-copy">
                              <span className="nf-library-settings-name">
                                {recent.name}
                                {recent.active ? ' — active' : ''}
                              </span>
                              <span className="nf-library-settings-path" title={recent.path}>
                                {recent.path}
                              </span>
                              {recent.missing ? (
                                <span className="nf-library-settings-missing">Not found</span>
                              ) : null}
                            </span>
                            <button
                              type="button"
                              className="nf-text-button"
                              data-settings-library-reveal={recent.path}
                              onClick={() => void revealLibraryPath(recent.path)}
                            >
                              Reveal
                            </button>
                            <button
                              type="button"
                              className="nf-text-button"
                              data-settings-library-remove={recent.path}
                              disabled={recent.active}
                              title={
                                recent.active
                                  ? 'Switch to another library before removing this one'
                                  : 'Remove from recents'
                              }
                              onClick={() => void removeRecentLibrary(recent.path)}
                            >
                              Remove
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                    <button
                      type="button"
                      className="nf-button"
                      data-settings-library-open="true"
                      onClick={() => void openLibrary()}
                    >
                      Open library…
                    </button>
                  </section>
                  <section className="nf-settings-section">
                    <h4 className="nf-settings-section-title">Settings file</h4>
                    <dl className="nf-settings-list">
                      <div>
                        <dt>Status</dt>
                        <dd data-settings-file-status={settingsStatus.state}>
                          {statusLabel(settingsStatus.state)}
                        </dd>
                      </div>
                      <div>
                        <dt>Schema version</dt>
                        <dd data-settings-schema-version="true">
                          {settingsStatus.state === 'newer'
                            ? settingsStatus.version ?? SETTINGS_SCHEMA_VERSION
                            : SETTINGS_SCHEMA_VERSION}
                        </dd>
                      </div>
                    </dl>
                    {settingsStatus.message === undefined ? null : (
                      <div data-settings-file-message="true">
                        <Details value={settingsStatus.message} />
                      </div>
                    )}
                    {settingsStatus.backupPath === undefined ? null : (
                      <p className="nf-settings-help" data-settings-backup-path="true">
                        A copy of the damaged file is kept at{' '}
                        <code>{settingsStatus.backupPath}</code>.
                      </p>
                    )}
                    {settingsStatus.migrated === true ? (
                      <p className="nf-settings-help" data-settings-migrated="true">
                        Settings were upgraded. Your values are kept.
                      </p>
                    ) : null}
                    {globalRecoveryAvailable ? (
                      <>
                        <p className="nf-settings-help">
                          Reset replaces these settings with the defaults. The note is not
                          changed.
                        </p>
                        <button
                          type="button"
                          className="nf-button"
                          data-settings-reset-file="true"
                          onClick={() => void runGlobalReset()}
                        >
                          Reset settings
                        </button>
                      </>
                    ) : null}
                    {globalResetError === null ? null : (
                      <p
                        className="nf-settings-help"
                        role="alert"
                        data-settings-file-recovery-error="true"
                      >
                        {globalResetError}
                      </p>
                    )}
                  </section>
                  <section className="nf-settings-section" data-document-settings-section="true">
                    <h4 className="nf-settings-section-title">Document settings</h4>
                    <dl className="nf-settings-list">
                      <div>
                        <dt>Status</dt>
                        <dd data-document-settings-file-status={documentSettingsStatus.state}>
                          {statusLabel(documentSettingsStatus.state)}
                        </dd>
                      </div>
                    </dl>
                    <p className="nf-settings-help">
                      Page overrides are stored per document. Resetting them never changes the
                      note.
                    </p>
                    {documentSettingsStatus.message === undefined ? null : (
                      <div data-document-settings-message="true">
                        <Details value={documentSettingsStatus.message} />
                      </div>
                    )}
                    {documentSettingsStatus.backupPath === undefined ? null : (
                      <p
                        className="nf-settings-help"
                        data-document-settings-corrupt-backup-path="true"
                      >
                        A copy of the damaged file is kept at{' '}
                        <code>{documentSettingsStatus.backupPath}</code>.
                      </p>
                    )}
                    {documentSettingsBackup === null ? null : (
                      <p
                        className="nf-settings-help"
                        data-document-settings-backup-path="true"
                      >
                        Newest valid backup:{' '}
                        <code>{documentSettingsBackup.path}</code>
                      </p>
                    )}
                    <div className="nf-dialog-inline-actions">
                      {documentRecoveryAvailable ? (
                        <button
                          type="button"
                          className="nf-button"
                          data-document-settings-reset="true"
                          disabled={documentRecoveryBusy}
                          onClick={() => {
                            setDocumentRecoveryError(null);
                            setDocumentRecoveryConfirm('reset');
                          }}
                        >
                          Reset overrides
                        </button>
                      ) : null}
                      {documentSettingsBackup === null ? null : (
                        <button
                          type="button"
                          className="nf-button"
                          data-document-settings-restore="true"
                          disabled={documentRecoveryBusy}
                          onClick={() => {
                            setDocumentRecoveryError(null);
                            setDocumentRecoveryConfirm('restore');
                          }}
                        >
                          Restore backup
                        </button>
                      )}
                    </div>
                    {documentRecoveryConfirm === null ? null : (
                      <div
                        className="nf-settings-warning"
                        role="group"
                        aria-label={
                          documentRecoveryConfirm === 'reset'
                            ? 'Confirm reset overrides'
                            : 'Confirm restore backup'
                        }
                        data-document-settings-confirm-panel={documentRecoveryConfirm}
                      >
                        <p>
                          {documentRecoveryConfirm === 'reset'
                            ? 'This removes every Page override. The note is not changed.'
                            : 'Restore the newest backup? The current file is saved as a backup first.'}
                        </p>
                        <div className="nf-dialog-inline-actions">
                          <button
                            type="button"
                            className="nf-button nf-button-primary"
                            data-document-settings-confirm={documentRecoveryConfirm}
                            disabled={documentRecoveryBusy}
                            onClick={() =>
                              void runDocumentRecovery(documentRecoveryConfirm)
                            }
                          >
                            {documentRecoveryConfirm === 'reset'
                              ? 'Reset overrides'
                              : 'Restore backup'}
                          </button>
                          <button
                            type="button"
                            className="nf-button"
                            data-document-settings-cancel="true"
                            disabled={documentRecoveryBusy}
                            onClick={() => setDocumentRecoveryConfirm(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                    {documentRecoveryError === null ? null : (
                      <p
                        className="nf-settings-help"
                        role="alert"
                        data-document-settings-recovery-error="true"
                      >
                        {documentRecoveryError}
                      </p>
                    )}
                  </section>
                  <section className="nf-settings-section">
                    <h4 className="nf-settings-section-title">About</h4>
                    <dl className="nf-settings-list">
                      <div>
                        <dt>Version</dt>
                        <dd data-settings-version="true">{appVersion ?? '…'}</dd>
                      </div>
                    </dl>
                  </section>
    </>
  );
}
