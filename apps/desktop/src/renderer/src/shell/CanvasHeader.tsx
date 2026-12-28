import { FileDown, Redo2, SlidersHorizontal, Undo2 } from 'lucide-react';
import { useShell } from '../state/shell';
import { useRuntime } from '../state/registry';
import { editingEnabledFor, readOnlyReasonTitle } from '../lib/editability';
import { shortcutHint } from '../../../shared/shortcuts';
import { redoActive, undoActive } from '../actions';
import { exportActiveDocument } from '../export/export-flow';
import { FindBar } from './FindBar';
import { CanvasFormatBar } from './CanvasFormatBar';
import { PagePosition } from './PagePosition';
import { ViewControls, ZoomControls } from './ViewControls';

export interface CanvasPageControls {
  /** The page model is re-measuring; the page indicator stays truthful. */
  updating: boolean;
  /** Whether the live Page layout inspector side panel is open. */
  inspectorOpen: boolean;
  /** Toggle the live Page layout inspector side panel. */
  onToggleInspector: () => void;
}

/**
 * Shell C header: the fixed 34 px strip inside the canvas panel.
 *
 * It is a sibling of the scroll container, never a child, so the canvas can
 * scroll while the controls stay put. Undo/redo are on the left; Page adds
 * Export after a divider; the find cluster sits in the empty centre (it shrinks
 * its input before any other control); then the canvas tools, in order: the
 * page position pager (Page only), the layout-aware zoom stepper, and the
 * icon-only layout/mode segments on the right. The 44 px Toolbar keeps only
 * tabs, `+`, overflow, and palette — it carries no canvas control (VH1).
 */
export function CanvasHeader({
  page,
}: {
  page?: CanvasPageControls;
}): JSX.Element {
  const activeTab = useShell((state) => state.activeTab);
  const { runtime } = useRuntime(activeTab);
  const editingEnabled = useShell((state) =>
    runtime === null ? false : editingEnabledFor(runtime, state.viewByDoc[runtime.packagePath]),
  );
  const canUndo =
    runtime !== null && editingEnabled && (runtime.canUndoText || runtime.canUndoStructural);
  const canRedo =
    runtime !== null && editingEnabled && (runtime.canRedoText || runtime.canRedoStructural);
  const disabledReason = readOnlyReasonTitle(runtime);
  const undoTitle = !editingEnabled
    ? `Undo — ${disabledReason}`
    : canUndo
      ? `Undo (${shortcutHint('undo')})`
      : 'Nothing to undo';
  const redoTitle = !editingEnabled
    ? `Redo — ${disabledReason}`
    : canRedo
      ? `Redo (${shortcutHint('redo')})`
      : 'Nothing to redo';

  return (
    <div className="nf-canvas-header" data-canvas-header="true">
      <div className="nf-header-group" role="group" aria-label="History">
        <button
          type="button"
          className="nf-header-button"
          data-header-undo="true"
          aria-label="Undo"
          title={undoTitle}
          disabled={!canUndo}
          onClick={() => undoActive()}
        >
          <Undo2 size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="nf-header-button"
          data-header-redo="true"
          aria-label="Redo"
          title={redoTitle}
          disabled={!canRedo}
          onClick={() => redoActive()}
        >
          <Redo2 size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
      {page === undefined ? null : (
        <>
          <span className="nf-header-divider" aria-hidden="true" />
          <div className="nf-header-group" role="group" aria-label="Page controls">
            {page.updating ? (
              <span key="page-updating" className="nf-page-status">
                Updating…
              </span>
            ) : null}
            <button
              key="page-inspector"
              type="button"
              className={`nf-header-export ${page.inspectorOpen ? 'nf-header-export-active' : ''}`}
              data-page-inspector-toggle="true"
              aria-pressed={page.inspectorOpen}
              title="Toggle live Page layout settings"
              onClick={page.onToggleInspector}
            >
              <SlidersHorizontal size={13} strokeWidth={1.6} aria-hidden="true" />
              Layout
            </button>
            <button
              key="page-export"
              type="button"
              className="nf-header-export"
              data-page-export="true"
              title={`Export to PDF (${shortcutHint('export-pdf')})`}
              aria-keyshortcuts="Meta+P"
              onClick={(event) => exportActiveDocument(event.currentTarget)}
            >
              <FileDown size={13} strokeWidth={1.6} aria-hidden="true" />
              Export PDF
            </button>
          </div>
        </>
      )}
      <div className="nf-header-spacer" />
      <CanvasFormatBar runtime={runtime} editingEnabled={editingEnabled} />
      <FindBar />
      <div className="nf-header-spacer" />
      <PagePosition />
      <ZoomControls />
      <ViewControls />
    </div>
  );
}
