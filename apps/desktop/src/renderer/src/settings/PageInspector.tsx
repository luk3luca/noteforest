/**
 * Live Page layout inspector docked inside Page View.
 *
 * Shares the exact `usePageSettingsController` and `PageAdvancedSettings`
 * controls as the Settings modal, but stays open beside the live paginated
 * surface so margin, density, card-width, typography, and gap tweaks take
 * effect immediately without closing and reopening Settings.
 */

import type { JSX } from 'react';
import { X } from 'lucide-react';
import { PAGE_DENSITY_MAX, PAGE_DENSITY_MIN, PAGE_DENSITY_STEP } from '@noteforest/layout';
import { usePageSettingsController } from './usePageSettingsController';
import {
  AdvancedLayoutFields,
  AdvancedTypographyFields,
} from './PageAdvancedSettings';
import {
  CHROME_SOURCES,
  MARGIN_KEYS,
  formatMm,
  hasMarginOverride,
  hasSetupOverride,
  hasThemeOverride,
  parseMm,
  type MarginKey,
} from './page-setup';
import {
  formatPageThemeNumber,
  PAGE_THEME_FIELD_SPECS,
  parsePageThemeNumber,
} from './page-advanced';
import { useSettingsStore } from '../state/settings';

const MARGIN_LABELS: Record<MarginKey, string> = {
  top: 'Top',
  right: 'Right',
  bottom: 'Bottom',
  left: 'Left',
};

const SIDE_MARGIN_PRESETS = [
  { label: '0 mm', value: '0' },
  { label: '4 mm', value: '4' },
  { label: '8 mm', value: '8' },
  { label: '12 mm', value: '12' },
] as const;

const PRESET_LABELS = {
  compact: 'Compact',
  comfortable: 'Comfortable',
  custom: 'Custom',
} as const;

const CHROME_SOURCE_LABELS = {
  none: 'None',
  document: 'Document',
  chapter: 'Chapter',
} as const;

const MARGIN_RANGE = { min: 0, max: 100 };

export function PageInspector({
  packagePath,
  documentId,
  onClose,
}: {
  packagePath: string;
  documentId: string;
  onClose: () => void;
}): JSX.Element {
  const controller = usePageSettingsController(packagePath, documentId, true);
  const saveState = useSettingsStore((state) => state.saveState);
  const scope = controller.scope;
  const marginValidation = controller.marginValidation;
  const setupOverridden = scope === 'document' && hasSetupOverride(controller.override);
  const marginGroupOverridden = scope === 'document' && hasMarginOverride(controller.override);
  const themeOverridden = scope === 'document' && hasThemeOverride(controller.override);
  const chromeOverridden = controller.hasChromeOverrides;
  const densityRange = {
    min: PAGE_DENSITY_MIN * 100,
    max: PAGE_DENSITY_MAX * 100,
    step: Math.round(PAGE_DENSITY_STEP * 100),
  };

  const stepMargin = (key: MarginKey, delta: number): void => {
    const current = parseMm(controller.marginDrafts[key]) ?? controller.layerSetup.margins[key];
    const next = Math.min(
      MARGIN_RANGE.max,
      Math.max(MARGIN_RANGE.min, Math.round((current + delta) * 100) / 100),
    );
    controller.setMargin(key, formatMm(next));
  };

  const stepMaxCardWidth = (delta: number): void => {
    const spec = PAGE_THEME_FIELD_SPECS.maxCardWidth;
    const current =
      parsePageThemeNumber(controller.themeDrafts.maxCardWidth) ??
      controller.layerTheme.maxCardWidth;
    const next = Math.min(spec.max, Math.max(spec.min, Math.round(current + delta)));
    controller.setThemeField('maxCardWidth', formatPageThemeNumber(next));
  };

  const leftVal = parseMm(controller.marginDrafts.left);
  const rightVal = parseMm(controller.marginDrafts.right);
  const activeSidePreset =
    leftVal !== null && rightVal !== null && Math.abs(leftVal - rightVal) < 1e-6
      ? formatMm(leftVal)
      : null;

  const statusText = controller.saving || saveState.status === 'saving'
    ? 'Saving…'
    : saveState.status === 'error'
      ? 'Save error'
      : 'Saved';

  const maxCardError = controller.themeValidation.errors.maxCardWidth;

  return (
    <aside
      className="nf-page-inspector"
      data-page-inspector="true"
      aria-label="Page layout inspector"
    >
      <div className="nf-page-inspector-head">
        <span className="nf-page-inspector-title">Page layout</span>
        <span
          className={`nf-page-inspector-status ${
            saveState.status === 'error'
              ? 'nf-settings-status-error'
              : controller.saving || saveState.status === 'saving'
                ? 'nf-settings-status-saving'
                : 'nf-settings-status-saved'
          }`}
        >
          {statusText}
        </span>
        <button
          type="button"
          className="nf-icon-button"
          aria-label="Close Page layout inspector"
          title="Close (Esc)"
          data-page-inspector-close="true"
          onClick={onClose}
        >
          <X size={14} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </div>

      <div className="nf-page-inspector-scope">
        <div className="nf-segmented nf-segmented-full" role="group" aria-label="Apply settings to">
          <button
            type="button"
            className="nf-segmented-item"
            data-inspector-scope="global"
            aria-pressed={scope === 'global'}
            onClick={() => controller.setScope('global')}
          >
            Global default
          </button>
          <button
            type="button"
            className="nf-segmented-item"
            data-inspector-scope="document"
            aria-pressed={scope === 'document'}
            onClick={() => controller.setScope('document')}
          >
            This note
          </button>
        </div>
      </div>

      <div className="nf-page-inspector-scroll">
        <section className="nf-inspector-section">
          <div className="nf-settings-section-head">
            <h4 className="nf-settings-section-title">Page &amp; margins</h4>
            {scope === 'document' && setupOverridden ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                onClick={() => controller.useGlobalSetup()}
              >
                Use global
              </button>
            ) : scope === 'global' ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                onClick={() => controller.resetSetup()}
              >
                Reset
              </button>
            ) : null}
          </div>

          <div className="nf-inspector-row">
            <span className="nf-inspector-label">Size</span>
            <div className="nf-segmented">
              {(['A4', 'A5', 'Letter'] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  className="nf-segmented-item"
                  aria-pressed={controller.size === size}
                  onClick={() => controller.setSize(size)}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>

          <div className="nf-inspector-row">
            <span className="nf-inspector-label">Orientation</span>
            <div className="nf-segmented">
              {(['portrait', 'landscape'] as const).map((orientation) => (
                <button
                  key={orientation}
                  type="button"
                  className="nf-segmented-item"
                  aria-pressed={controller.orientation === orientation}
                  onClick={() => controller.setOrientation(orientation)}
                >
                  {orientation === 'portrait' ? 'Portrait' : 'Landscape'}
                </button>
              ))}
            </div>
          </div>

          <div className="nf-inspector-row">
            <span className="nf-inspector-label">Side margins</span>
            <div className="nf-segmented" role="group" aria-label="Quick left and right margins">
              {SIDE_MARGIN_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  className="nf-segmented-item"
                  data-inspector-side-margin={preset.value}
                  aria-pressed={activeSidePreset === preset.value}
                  onClick={() => controller.setHorizontalMargins(preset.value)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="nf-inspector-margin-grid">
            {MARGIN_KEYS.map((key) => {
              const fieldError = marginValidation.fieldErrors[key];
              return (
                <div className="nf-margin-field" key={key}>
                  <label className="nf-margin-label" htmlFor={`inspector-margin-${key}`}>
                    {MARGIN_LABELS[key]}
                    {controller.isMarginOverridden(key) ? (
                      <span className="nf-override-dot" title="Overridden for this note" />
                    ) : null}
                  </label>
                  <div className="nf-margin-input-row">
                    <input
                      id={`inspector-margin-${key}`}
                      className="nf-input nf-margin-input"
                      type="text"
                      inputMode="decimal"
                      value={controller.marginDrafts[key]}
                      aria-label={`${MARGIN_LABELS[key]} margin in millimetres`}
                      aria-invalid={fieldError === undefined ? undefined : true}
                      data-inspector-margin={key}
                      onChange={(event) => controller.setMargin(key, event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                        event.preventDefault();
                        stepMargin(
                          key,
                          (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 5 : 1),
                        );
                      }}
                    />
                    <span className="nf-margin-unit">mm</span>
                  </div>
                </div>
              );
            })}
          </div>
          {marginValidation.groupError !== null ? (
            <p className="nf-settings-inline-error" role="alert">
              {marginValidation.groupError}
            </p>
          ) : null}
          {marginGroupOverridden ? (
            <button
              type="button"
              className="nf-button nf-button-quiet nf-inspector-inline-btn"
              onClick={() => controller.useGlobalMargins()}
            >
              Use global margins
            </button>
          ) : null}
        </section>

        <section className="nf-inspector-section">
          <div className="nf-settings-section-head">
            <h4 className="nf-settings-section-title">Density &amp; width</h4>
            {scope === 'document' && themeOverridden ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                onClick={() => controller.useGlobalTheme()}
              >
                Use global
              </button>
            ) : scope === 'global' ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                onClick={() => controller.resetTheme()}
              >
                Reset
              </button>
            ) : null}
          </div>

          <div className="nf-inspector-density">
            <div className="nf-inspector-row">
              <label className="nf-inspector-label" htmlFor="inspector-density">
                Density
                {controller.isDensityOverridden ? (
                  <span className="nf-override-dot" title="Overridden for this note" />
                ) : null}
              </label>
              <span className="nf-density-value">{controller.densityPercent}%</span>
            </div>
            <input
              id="inspector-density"
              type="range"
              className="nf-range nf-inspector-range"
              min={densityRange.min}
              max={densityRange.max}
              step={densityRange.step}
              value={controller.densityPercent}
              aria-label="Page density"
              aria-valuetext={`${controller.densityPercent}%`}
              data-inspector-density="true"
              onChange={(event) => controller.queueDensity(Number(event.target.value))}
            />
          </div>

          <div className="nf-inspector-row">
            <label className="nf-inspector-label" htmlFor="inspector-max-card-width">
              Max card width
              {controller.isThemeFieldOverridden('maxCardWidth') ? (
                <span className="nf-override-dot" title="Overridden for this note" />
              ) : null}
            </label>
            <div className="nf-margin-input-row">
              <button
                type="button"
                className="nf-icon-button"
                title="Decrease max card width by 50 px"
                aria-label="Decrease max card width"
                onClick={() => stepMaxCardWidth(-50)}
              >
                −
              </button>
              <input
                id="inspector-max-card-width"
                className="nf-input nf-margin-input"
                type="text"
                inputMode="decimal"
                value={controller.themeDrafts.maxCardWidth}
                aria-label="Max card width in pixels"
                aria-invalid={maxCardError === undefined ? undefined : true}
                data-inspector-max-card-width="true"
                onChange={(event) => controller.setThemeField('maxCardWidth', event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                  event.preventDefault();
                  stepMaxCardWidth((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 50 : 10));
                }}
              />
              <span className="nf-margin-unit">px</span>
              <button
                type="button"
                className="nf-icon-button"
                title="Increase max card width by 50 px"
                aria-label="Increase max card width"
                onClick={() => stepMaxCardWidth(50)}
              >
                +
              </button>
            </div>
          </div>
          {maxCardError !== undefined ? (
            <p className="nf-settings-inline-error" role="alert">
              {maxCardError}
            </p>
          ) : null}

          <div className="nf-inspector-row">
            <span className="nf-inspector-label">Preset</span>
            <div className="nf-segmented">
              {(['compact', 'comfortable', 'custom'] as const).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="nf-segmented-item"
                  aria-pressed={controller.preset === preset}
                  onClick={() => controller.requestPreset(preset)}
                >
                  {PRESET_LABELS[preset]}
                </button>
              ))}
            </div>
          </div>

          {controller.presetWarning !== null ? (
            <div className="nf-settings-warning" role="alert">
              <p>
                Switch to {PRESET_LABELS[controller.presetWarning]} and replace custom values?
              </p>
              <div className="nf-dialog-inline-actions">
                <button
                  type="button"
                  className="nf-button"
                  onClick={() => controller.confirmPresetSwitch()}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className="nf-button nf-button-quiet"
                  onClick={() => controller.cancelPresetSwitch()}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </section>

        <section className="nf-inspector-section">
          <details className="nf-settings-advanced">
            <summary className="nf-settings-advanced-summary">
              Header &amp; footer
              {chromeOverridden ? <span className="nf-override-dot" /> : null}
            </summary>
            <div className="nf-settings-advanced-body">
              {(['header', 'footer'] as const).map((field) => (
                <div className="nf-inspector-row" key={field}>
                  <span className="nf-inspector-label">
                    {field === 'header' ? 'Header' : 'Footer'}
                  </span>
                  <div className="nf-segmented">
                    {CHROME_SOURCES.map((source) => (
                      <button
                        key={source}
                        type="button"
                        className="nf-segmented-item"
                        aria-pressed={controller.layerChrome[field] === source}
                        onClick={() => controller.setChromeSource(field, source)}
                      >
                        {CHROME_SOURCE_LABELS[source]}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <label className="nf-settings-check">
                <input
                  type="checkbox"
                  checked={controller.layerChrome.pageNumber}
                  onChange={(event) => controller.setChromePageNumber(event.target.checked)}
                />
                <span>Show “Page N of M”</span>
              </label>
            </div>
          </details>

          <AdvancedTypographyFields controller={controller} />
          <AdvancedLayoutFields controller={controller} />
        </section>
      </div>
    </aside>
  );
}
