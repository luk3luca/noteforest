/**
 * Batch A Export sheet: one modal surface for Configure, Overwrite, Progress,
 * Done, Failed, and Cancelled. The folder picker is the only native surface;
 * there is no save dialog. Warnings are never truncated.
 */

import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { ExportWarning } from '../../../shared/export';
import { exportFileName, joinExportPath, parsePageRanges, pdfBaseNameForTitle } from '../../../shared/export';
import { Details } from '../shell/Details';
import {
  exportFailureMessage,
  warningDetailsValue,
  warningRowLabel,
} from './export-copy';
import {
  cancelActiveExport,
  cancelReplaceExport,
  chooseExportFolder,
  clearExportReturnFocus,
  confirmReplaceExport,
  dismissCancelPrompt,
  dismissExportStatus,
  openExportedPdf,
  peekExportReturnFocus,
  requestCancelExport,
  retryExport,
  revealExportedPdf,
  setExportBaseName,
  setExportChapterId,
  setExportPageRange,
  setExportScopeKind,
  startExport,
  useExportUi,
  type ExportUiStatus,
} from './export-flow';

const PHASE_LABELS: Record<string, string> = {
  queued: 'Preparing…',
  snapshot: 'Reading the document…',
  model: 'Building pages…',
  print: 'Printing…',
  validate: 'Checking the PDF…',
  write: 'Writing the file…',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function phaseLabel(phase: string | null): string {
  if (phase === null) return 'Preparing…';
  return PHASE_LABELS[phase] ?? phase;
}

function percent(progress: number): number {
  return Math.max(0, Math.min(100, Math.round(progress * 100)));
}

function pageSizeLabel(size: string): string {
  return size === 'Letter' ? 'Letter' : size;
}

/**
 * Warning rows name the source and the group only; every raw message lives in
 * one Details block (A-22.11), so a body never carries a paragraph.
 */
function WarningRows({ warnings }: { warnings: readonly ExportWarning[] }): JSX.Element | null {
  if (warnings.length === 0) return null;
  return (
    <ul className="nf-export-warning-list" data-export-warning-rows="true">
      {warnings.map((warning, index) => (
        <li key={`${warning.kind}-${warning.code}-${index}`} data-export-warning-row="true">
          {warningRowLabel(warning)}
        </li>
      ))}
    </ul>
  );
}

/**
 * The sheet is mounted only while the export surface is visible. The gate
 * exists so the modal's mount/unmount lifecycle is real: focus capture runs on
 * open and the cleanup restores focus (and clears the pending trigger) on
 * close. A permanently mounted component returning `null` would run that
 * capture once at app startup and never on dismiss.
 */
export function exportSheetVisible(status: ExportUiStatus): boolean {
  return status !== 'idle';
}

export function ExportSheet(): JSX.Element | null {
  const status = useExportUi((state) => state.status);
  if (!exportSheetVisible(status)) return null;
  return <ExportSheetModal />;
}

function ExportSheetModal(): JSX.Element | null {
  const status = useExportUi((state) => state.status);
  const folder = useExportUi((state) => state.folder);
  const baseName = useExportUi((state) => state.baseName);
  const outputPath = useExportUi((state) => state.outputPath);
  const documentTitle = useExportUi((state) => state.documentTitle);
  const layout = useExportUi((state) => state.layout);
  const pageSetup = useExportUi((state) => state.pageSetup);
  const density = useExportUi((state) => state.density);
  const chapters = useExportUi((state) => state.chapters);
  const scopeKind = useExportUi((state) => state.scopeKind);
  const chapterId = useExportUi((state) => state.chapterId);
  const pageRange = useExportUi((state) => state.pageRange);
  const phase = useExportUi((state) => state.phase);
  const progress = useExportUi((state) => state.progress);
  const pageCount = useExportUi((state) => state.pageCount);
  const cancelling = useExportUi((state) => state.cancelling);
  const cancelPrompt = useExportUi((state) => state.cancelPrompt);
  const error = useExportUi((state) => state.error);
  const warnings = useExportUi((state) => state.warnings);
  const overwrite = useExportUi((state) => state.overwrite);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // The sheet is removed by the export store, not by React Aria's dismiss
  // callback; restore the trigger explicitly (Settings does the same).
  const initialReturnFocus = peekExportReturnFocus();
  const returnFocusRef = useRef<HTMLElement | null>(
    initialReturnFocus ??
      (typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null),
  );
  const returnFocusWasPageExport = useRef(
    initialReturnFocus?.hasAttribute('data-page-export') === true,
  );
  useEffect(
    () => () => {
      const original = returnFocusRef.current;
      clearExportReturnFocus();
      if (original === null) return;
      // Run after React Aria's modal focus scope restores; otherwise its
      // restore wins and the trigger never regains focus. A page-model update
      // can replace the header button while the sheet is open, so fall back to
      // the current Page export control when the original node is gone.
      requestAnimationFrame(() => {
        if (document.querySelector('[role="dialog"]') !== null) return;
        const target =
          original.isConnected
            ? original
            : returnFocusWasPageExport.current
              ? document.querySelector<HTMLElement>('[data-page-export="true"]')
              : null;
        if (target !== null && target.isConnected) {
          target.focus({ preventScroll: true });
        }
      });
    },
    [],
  );

  const fileName = exportFileName(baseName);
  const normalizedBase = pdfBaseNameForTitle(baseName);
  const sanitized = normalizedBase !== baseName.trim().replace(/\.pdf$/i, '').trim();
  const destination =
    outputPath ?? (folder === null ? '' : joinExportPath(folder, fileName));
  const value = percent(progress);
  const summary = pageSetup === null
    ? null
    : `${pageSizeLabel(pageSetup.size)} ${
        pageSetup.orientation === 'landscape' ? 'landscape' : 'portrait'
      } · ${pageSetup.margins.top} mm`;
  const densityPercent = density === null ? null : Math.round(density * 100);
  const pageRangeCheck =
    scopeKind === 'pages' ? parsePageRanges(pageRange, pageCount) : null;
  const scopeInvalid =
    (scopeKind === 'pages' && (pageRangeCheck === null || !pageRangeCheck.ok)) ||
    (scopeKind === 'chapter' && chapterId === null);
  // Retry returns to Configure with the same destination. A sheet that failed
  // before a folder existed (an export that could not open at all) has nothing
  // to retry here; the user closes it and starts a fresh export.
  const canRetry = folder !== null && folder.trim().length > 0;

  const close = (): void => {
    if (status === 'running') {
      requestCancelExport();
      return;
    }
    if (status === 'confirm-overwrite') {
      cancelReplaceExport();
      return;
    }
    dismissExportStatus();
  };

  return (
    <ModalOverlay
      className="nf-overlay nf-export-overlay"
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Modal className="nf-export-modal">
        <Dialog
          className="nf-export-sheet"
          aria-label="Export PDF"
          data-export-sheet="true"
          data-export-status={status}
        >
          <header className="nf-export-head">
            <h2 className="nf-export-title">
              {status === 'running'
                ? 'Exporting PDF…'
                : status === 'done'
                  ? 'PDF exported'
                  : status === 'failed'
                    ? 'Export failed'
                    : status === 'cancelled'
                      ? 'Export cancelled'
                      : status === 'confirm-overwrite'
                        ? 'Replace existing PDF?'
                        : 'Export PDF'}
            </h2>
            <button
              type="button"
              className="nf-icon-button"
              aria-label="Close"
              title="Close (Esc)"
              data-export-close="true"
              onClick={close}
            >
              <X size={13} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </header>

          <div className="nf-export-body">
            {status === 'configure' ? (
              <>
                <section className="nf-export-section">
                  <h3 className="nf-export-section-title">Destination</h3>
                  <div className="nf-export-field">
                    <span className="nf-export-label">Folder</span>
                    <div className="nf-export-folder-row">
                      <code className="nf-export-folder" data-export-folder="true">
                        {folder === null || folder.length === 0 ? 'No folder chosen' : folder}
                      </code>
                      <button
                        type="button"
                        className="nf-button"
                        data-export-choose-folder="true"
                        onClick={() => void chooseExportFolder()}
                      >
                        Choose…
                      </button>
                    </div>
                  </div>
                  <label className="nf-export-field">
                    <span className="nf-export-label">File name</span>
                    <span className="nf-export-filename-row">
                      <input
                        className="nf-input nf-export-filename"
                        value={baseName}
                        placeholder="Untitled"
                        aria-label="File name"
                        data-export-filename="true"
                        onChange={(event) => setExportBaseName(event.target.value)}
                      />
                      <span className="nf-export-suffix" data-export-suffix="true">
                        .pdf
                      </span>
                    </span>
                    {sanitized ? (
                      <span className="nf-export-help" data-export-sanitized="true">
                        Saved as {fileName}
                      </span>
                    ) : null}
                    <span className="nf-export-help" data-export-filename-note="true">
                      The file is named after the note.
                    </span>
                  </label>
                  <div className="nf-export-destination">
                    <span className="nf-export-label">Destination</span>
                    <code data-export-destination="true">{destination || 'Choose a folder'}</code>
                  </div>
                </section>

                <section className="nf-export-section">
                  <h3 className="nf-export-section-title">What will be exported</h3>
                  <p className="nf-export-summary" data-export-summary="true">
                    {layout === 'continuous'
                      ? 'Page layout'
                      : `Page layout${documentTitle === null ? '' : ` · ${documentTitle}`}`}
                    {summary === null ? '' : ` · ${summary}`}
                    {densityPercent === null ? '' : ` · ${densityPercent}%`}
                  </p>
                  <p className="nf-export-help">
                    {pageCount === null
                      ? 'Page count is calculated at export'
                      : `${pageCount} ${pageCount === 1 ? 'page' : 'pages'} in document`}
                  </p>
                  <div className="nf-export-scope" role="radiogroup" aria-label="Export range">
                    <button
                      type="button"
                      className="nf-button nf-export-scope-btn"
                      data-export-scope="all"
                      aria-pressed={scopeKind === 'all'}
                      onClick={() => setExportScopeKind('all')}
                    >
                      Whole document
                    </button>
                    {chapters.length > 0 ? (
                      <button
                        type="button"
                        className="nf-button nf-export-scope-btn"
                        data-export-scope="chapter"
                        aria-pressed={scopeKind === 'chapter'}
                        onClick={() => setExportScopeKind('chapter')}
                      >
                        Chapter
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="nf-button nf-export-scope-btn"
                      data-export-scope="pages"
                      aria-pressed={scopeKind === 'pages'}
                      onClick={() => setExportScopeKind('pages')}
                    >
                      Page range
                    </button>
                  </div>
                  {scopeKind === 'chapter' && chapters.length > 0 ? (
                    <label className="nf-export-field">
                      <span className="nf-export-label">Chapter</span>
                      <select
                        className="nf-input"
                        data-export-chapter-select="true"
                        value={chapterId ?? chapters[0]!.id}
                        onChange={(event) => setExportChapterId(event.target.value)}
                      >
                        {chapters.map((chapter, index) => (
                          <option key={chapter.id} value={chapter.id}>
                            {index + 1}. {chapter.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {scopeKind === 'pages' ? (
                    <label className="nf-export-field">
                      <span className="nf-export-label">Pages</span>
                      <input
                        className="nf-input"
                        data-export-page-range="true"
                        value={pageRange}
                        placeholder="e.g. 1-3, 5"
                        onChange={(event) => setExportPageRange(event.target.value)}
                      />
                      {pageRangeCheck !== null && !pageRangeCheck.ok ? (
                        <span className="nf-export-help nf-export-error-inline" role="alert">
                          {pageRangeCheck.message}
                        </span>
                      ) : pageRangeCheck !== null && pageRangeCheck.ok ? (
                        <span className="nf-export-help">
                          {pageRangeCheck.pages.length}{' '}
                          {pageRangeCheck.pages.length === 1 ? 'page' : 'pages'} selected
                        </span>
                      ) : null}
                    </label>
                  ) : null}
                </section>
              </>
            ) : null}

            {status === 'confirm-overwrite' ? (
              <section className="nf-export-section" data-export-overwrite="true">
                <p className="nf-export-copy">
                  A file already exists there. Replacing it cannot be undone.
                </p>
                <code className="nf-export-output" data-export-output-path="true">
                  {outputPath}
                </code>
                <p className="nf-export-help">Cancel keeps the existing file.</p>
              </section>
            ) : null}

            {status === 'running' ? (
              <section
                className="nf-export-section"
                data-export-progress={value}
                aria-live="polite"
              >
                <div className="nf-export-progress-head">
                  <span data-export-phase-label="true">{phaseLabel(phase)}</span>
                  <span className="nf-export-percent" data-export-percent="true">
                    {value}%
                  </span>
                </div>
                <div
                  className="nf-export-bar"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={value}
                  aria-label="Export progress"
                >
                  <span style={{ width: `${value}%` }} />
                </div>
                <code className="nf-export-output" data-export-output-path="true">
                  {outputPath}
                </code>
                {cancelPrompt ? (
                  <div className="nf-export-cancel-prompt" data-export-cancel-prompt="true">
                    <p className="nf-export-copy">Cancel this export? No file will be written.</p>
                    <div className="nf-export-inline-actions">
                      <button
                        type="button"
                        className="nf-button"
                        data-export-keep-exporting="true"
                        onClick={dismissCancelPrompt}
                      >
                        Keep exporting
                      </button>
                      <button
                        type="button"
                        className="nf-button nf-button-danger"
                        data-export-confirm-cancel="true"
                        disabled={cancelling}
                        onClick={() => void cancelActiveExport()}
                      >
                        Cancel export
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>
            ) : null}

            {status === 'done' ? (
              <section
                className="nf-export-section"
                data-export-done="true"
                role="status"
                aria-live="polite"
              >
                <p className="nf-export-copy" data-export-done-pages="true">
                  {pageCount === null
                    ? 'The PDF was written.'
                    : `${pageCount} ${pageCount === 1 ? 'page' : 'pages'} · ${
                        overwrite ? 'replaced' : 'written'
                      }.`}
                </p>
                <code className="nf-export-output" data-export-output-path="true">
                  {outputPath}
                </code>
                <WarningRows warnings={warnings} />
                {warnings.length === 0 ? null : (
                  <Details value={warningDetailsValue(warnings)} />
                )}
              </section>
            ) : null}

            {status === 'failed' ? (
              <section className="nf-export-section" data-export-failed="true" role="alert">
                <p className="nf-export-copy" data-export-error-message="true">
                  {exportFailureMessage(error?.code)}
                </p>
                <WarningRows warnings={[...(error?.details ?? []), ...warnings]} />
                <div data-export-code={error?.code ?? 'internal-error'}>
                  <Details
                    value={[
                      error?.message ?? 'The export stopped unexpectedly.',
                      ...(error?.details ?? []).map((warning) => warning.message),
                      ...warnings.map((warning) => warning.message),
                      `Code: ${error?.code ?? 'internal-error'}`,
                    ].join('\n')}
                  />
                </div>
              </section>
            ) : null}

            {status === 'cancelled' ? (
              <section
                className="nf-export-section"
                data-export-cancelled="true"
                role="status"
                aria-live="polite"
              >
                <p className="nf-export-copy">Export cancelled. No file was written.</p>
                <code className="nf-export-output">{outputPath}</code>
              </section>
            ) : null}
          </div>

          <footer className="nf-export-actions nf-dialog-actions">
            <span className="nf-dialog-spacer" />
            {status === 'configure' ? (
              <>
                <button
                  type="button"
                  className="nf-button"
                  data-export-dismiss="true"
                  onClick={dismissExportStatus}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="nf-button nf-button-primary"
                  data-export-start="true"
                  disabled={scopeInvalid}
                  onClick={() => void startExport()}
                >
                  Export
                </button>
              </>
            ) : null}
            {status === 'confirm-overwrite' ? (
              <>
                <button
                  ref={cancelRef}
                  type="button"
                  className="nf-button"
                  data-export-cancel-confirm="true"
                  autoFocus
                  onClick={cancelReplaceExport}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="nf-button nf-button-danger"
                  data-export-replace="true"
                  onClick={confirmReplaceExport}
                >
                  Replace PDF
                </button>
              </>
            ) : null}
            {status === 'running' ? (
              <button
                type="button"
                className="nf-button"
                data-export-cancel="true"
                disabled={cancelling}
                onClick={() => void cancelActiveExport()}
              >
                {cancelling ? 'Cancelling…' : 'Cancel'}
              </button>
            ) : null}
            {status === 'done' ? (
              <>
                <button
                  type="button"
                  className="nf-button"
                  data-export-reveal="true"
                  onClick={() => void revealExportedPdf()}
                >
                  Reveal in Finder
                </button>
                <button
                  type="button"
                  className="nf-button"
                  data-export-open="true"
                  onClick={() => void openExportedPdf()}
                >
                  Open PDF
                </button>
                <button
                  type="button"
                  className="nf-button nf-button-primary"
                  data-export-dismiss="true"
                  onClick={dismissExportStatus}
                >
                  Done
                </button>
              </>
            ) : null}
            {status === 'failed' ? (
              <>
                <button
                  type="button"
                  className="nf-button"
                  data-export-dismiss="true"
                  onClick={dismissExportStatus}
                >
                  Close
                </button>
                {canRetry ? (
                  <button
                    type="button"
                    className="nf-button nf-button-primary"
                    data-export-retry="true"
                    onClick={retryExport}
                  >
                    Retry
                  </button>
                ) : null}
              </>
            ) : null}
            {status === 'cancelled' ? (
              <>
                <button
                  type="button"
                  className="nf-button"
                  data-export-dismiss="true"
                  onClick={dismissExportStatus}
                >
                  Close
                </button>
                {canRetry ? (
                  <button
                    type="button"
                    className="nf-button nf-button-primary"
                    data-export-retry="true"
                    onClick={retryExport}
                  >
                    Retry
                  </button>
                ) : null}
              </>
            ) : null}
          </footer>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
