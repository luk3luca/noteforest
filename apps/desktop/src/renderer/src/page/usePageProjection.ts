/**
 * Shared Page content projection hook (R-07).
 *
 * Page Read/Edit (`PageView`) and the Settings live preview
 * (`PageSettingsPreview`) both run `usePageModel` and project its output with
 * `projectPageContent` using the freshest canonical content. This hook owns
 * that projection and the display-asset filtering so the two surfaces cannot
 * drift in segment HTML, defects, anchor warnings, or chrome.
 */

import { useMemo } from 'react';
import type { PageGeometry, PageSettings } from '@noteforest/layout';
import type { DocumentRuntime } from '../state/runtime';
import { projectPageContent, type PageProjection } from './projection';
import type { PageModelState } from './usePageModel';

/**
 * Project the current Page model into per-page segments, defects, anchor
 * warnings, and chrome records.
 *
 * `contentBlocks` prefers the live runtime blocks so a committed edit renders
 * immediately while the measured model re-runs; the print compositor passes
 * nothing and uses the measured `document.blocks` instead. Failed assets are
 * removed from the display map before projection, so a broken `<img>` becomes
 * the app placeholder rather than the browser glyph.
 */
export function usePageProjection(
  model: PageModelState,
  runtime: DocumentRuntime,
  settings: PageSettings,
  geometry: PageGeometry,
): PageProjection {
  const displayAssets = useMemo(() => {
    const next: Record<string, string> = { ...model.assetUrls };
    for (const assetId of model.failedAssetIds) delete next[assetId];
    return next;
  }, [model.assetUrls, model.failedAssetIds]);
  return useMemo(() => {
    if (model.document === null || model.layout === null) {
      return { pages: [], blockingDefects: [] };
    }
    return projectPageContent({
      document: model.document,
      contentBlocks: runtime.document.blocks,
      blocks: model.layout.blockById,
      pages: model.pages,
      defects: model.defects,
      anchors: model.layout.anchors,
      settings,
      geometry,
      assets: displayAssets,
    });
  }, [
    model.document,
    model.layout,
    model.pages,
    model.defects,
    settings,
    geometry,
    displayAssets,
    runtime.document,
  ]);
}
