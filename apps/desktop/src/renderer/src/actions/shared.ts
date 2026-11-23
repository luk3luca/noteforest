/**
 * Shared action selectors and toast reporting used by every action family.
 *
 * Split from  (R-08a); behavior and exports are unchanged.
 */

import { type ApplyOutcome, type DocumentRuntime } from '../state/runtime';
import { type Document } from '@noteforest/core';
import { documentHealthSection, firstRepairHealthRowId, type DocumentHealthSectionId } from '../lib/document-health-sections';
import { editingEnabledFor, readOnlyReasonToast } from '../lib/editability';
import { type TabInfo, useShell } from '../state/shell';
import { documentHealthReport } from '../shell/useDocumentHealth';
import { errorToast } from '../lib/toast-details';
import { getRuntime } from '../state/registry';
import { toast } from 'sonner';

export function shell() {
  return useShell.getState();
}

export function activeRuntime(): DocumentRuntime | null {
  return getRuntime(shell().activeTab);
}

/**
 * The single global editability gate. It is true only for an active editable
 * runtime in Continuous + Edit; Page and Continuous Read are both false.
 */
export function activeEditingEnabled(): boolean {
  const runtime = activeRuntime();
  return runtime !== null && editingEnabledFor(runtime, shell().viewByDoc[runtime.packagePath]);
}

/** Report a read-mode block once; returns true when the caller must stop. */
export function blockedByReadMode(runtime: DocumentRuntime): boolean {
  if (editingEnabledFor(runtime, shell().viewByDoc[runtime.packagePath])) return false;
  toast.info(readOnlyReasonToast(runtime));
  return true;
}

/**
 * The one entry point for every Document health affordance (S2).
 *
 * Health is a sidebar section, not a sheet: the status chip, the palette and the
 * block lost-anchor chip all land there. When the caller knows an issue (a
 * specific anchor, or the status chip's first repair row) the row is selected
 * and its 520 px repair modal opens; otherwise the section is revealed with
 * `Anchors to fix` expanded. Read mode is not gated here: the list is a
 * read-only audit and the modal disables its mutations.
 */
export function openDocumentHealth(
  options: {
    anchorId?: string;
    section?: DocumentHealthSectionId;
    openFirstRepair?: boolean;
  } = {},
): void {
  const state = shell();
  state.setSidebarTab('health');
  state.setSidebarCollapsed(false);
  const runtime = activeRuntime();
  if (runtime === null) {
    if (options.section !== undefined) state.setHealthSectionOpen(options.section, true);
    else state.setHealthSectionOpen('anchors', true);
    return;
  }
  const report = documentHealthReport(runtime);
  let rowId: string | null = null;
  if (options.anchorId !== undefined) {
    rowId = `anchor:${options.anchorId}`;
    if (!report.rows.some((row) => row.id === rowId)) rowId = null;
  } else if (options.openFirstRepair === true) {
    rowId = firstRepairHealthRowId(report.rows);
  }
  if (options.section !== undefined) state.setHealthSectionOpen(options.section, true);
  if (rowId !== null) {
    const row = report.rows.find((candidate) => candidate.id === rowId);
    if (row !== undefined) state.setHealthSectionOpen(documentHealthSection(row.category).id, true);
    state.setHealthSelectedRowId(rowId);
    state.openDialog({ kind: 'health-issue', rowId });
    return;
  }
  if (options.section === undefined) state.setHealthSectionOpen('anchors', true);
}

export function activeTab(): TabInfo | undefined {
  const state = shell();
  return state.tabs.find((tab) => tab.packagePath === state.activeTab);
}

export function report(outcome: ApplyOutcome | Promise<ApplyOutcome | void> | void): void {
  if (outcome === undefined) return;
  if (outcome instanceof Promise) {
    void outcome.then((value) => {
      if (value === undefined || value === null) return;
      if (!value.ok) {
        errorToast(value.message ?? 'That command isn’t available right now.', value.details);
        return;
      }
      if (value.notice !== undefined) toast.info(value.notice);
    });
    return;
  }
  if (!outcome.ok) {
    errorToast(outcome.message ?? 'That command isn’t available right now.', outcome.details);
    return;
  }
  if (outcome.notice !== undefined) toast.info(outcome.notice);
}

