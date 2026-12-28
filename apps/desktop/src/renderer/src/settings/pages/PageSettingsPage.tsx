import { AdvancedTypographyFields, PageLayoutSection } from '../PageAdvancedSettings';
import { CHROME_SOURCES, MARGIN_KEYS, formatMm, hasMarginOverride, hasSetupOverride, hasThemeOverride, parseMm, type MarginKey } from '../page-setup';
import { PAGE_DENSITY_MAX, PAGE_DENSITY_MIN, PAGE_DENSITY_STEP } from '@noteforest/layout';
import { usePageSettingsController } from '../usePageSettingsController';

/** Page settings page extracted from SettingsDialog (R-08b1). */

const MARGIN_LABELS: Record<MarginKey, string> = {
  top: 'Top',
  right: 'Right',
  bottom: 'Bottom',
  left: 'Left',
};

const PRESET_LABELS = {
  compact: 'Compact',
  comfortable: 'Comfortable',
  custom: 'Custom',
} as const;

const CHROME_SOURCE_LABELS = {
  none: 'None',
  document: 'Document title',
  chapter: 'Chapter title',
} as const;

const MARGIN_RANGE = { min: 0, max: 100, step: 1 };

const SIDE_MARGIN_PRESETS = [
  { label: '0 mm', value: '0' },
  { label: '4 mm', value: '4' },
  { label: '8 mm', value: '8' },
  { label: '12 mm', value: '12' },
] as const;

export function PageSettingsPage({ controller, documentAvailable }: { controller: ReturnType<typeof usePageSettingsController>; documentAvailable: boolean }): JSX.Element {
  const pageSettings = controller;
  const pageScope = pageSettings.scope;
  const marginValidation = pageSettings.marginValidation;
  const marginErrorId = 'page-margin-error';
  const setupOverridden =
    pageScope === 'document' && hasSetupOverride(pageSettings.override);
  const marginGroupOverridden =
    pageScope === 'document' && hasMarginOverride(pageSettings.override);
  const themeOverridden =
    pageScope === 'document' && hasThemeOverride(pageSettings.override);
  const chromeOverridden = pageSettings.hasChromeOverrides;
  const densityRange = {
    min: PAGE_DENSITY_MIN * 100,
    max: PAGE_DENSITY_MAX * 100,
    step: Math.round(PAGE_DENSITY_STEP * 100),
  };
  const stepMargin = (key: MarginKey, delta: number): void => {
    const current = parseMm(pageSettings.marginDrafts[key]) ?? pageSettings.layerSetup.margins[key];
    const next = Math.min(
      MARGIN_RANGE.max,
      Math.max(MARGIN_RANGE.min, Math.round((current + delta) * 100) / 100),
    );
    pageSettings.setMargin(key, formatMm(next));
  };
  const stepAllSides = (delta: number): void => {
    const current = parseMm(pageSettings.allSidesValue) ?? pageSettings.layerSetup.margins.top;
    const next = Math.min(
      MARGIN_RANGE.max,
      Math.max(MARGIN_RANGE.min, Math.round((current + delta) * 100) / 100),
    );
    pageSettings.setAllSides(formatMm(next));
  };

  const globalPage = (
    <>
      <p className="nf-settings-help" data-page-lens-help="true">
        Page, Page Edit, the preview, and PDF share these settings.
      </p>

      <div
        className="nf-settings-scope"
        data-page-scope="true"
        data-settings-scope="true"
        role="group"
        aria-label="Page settings scope"
      >
        <span className="nf-settings-row-label">Apply to</span>
        <div className="nf-segmented">
          <button
            type="button"
            className="nf-segmented-item"
            data-page-scope-option="global"
            aria-pressed={pageScope === 'global'}
            onClick={() => pageSettings.setScope('global')}
          >
            Global default
          </button>
          <button
            type="button"
            className="nf-segmented-item"
            data-page-scope-option="document"
            aria-pressed={pageScope === 'document'}
            disabled={!documentAvailable}
            title={
              documentAvailable
                ? undefined
                : 'Open a note to override Page settings.'
            }
            onClick={() => pageSettings.setScope('document')}
          >
            This document
          </button>
        </div>
      </div>

      <section className="nf-settings-section" data-page-setup-section="true">
        <div className="nf-settings-section-head">
          <h4 className="nf-settings-section-title">Page setup</h4>
          <div className="nf-settings-section-actions">
            {pageScope === 'document' && setupOverridden ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-setup-use-global="true"
                onClick={() => pageSettings.useGlobalSetup()}
              >
                Use global
              </button>
            ) : null}
            {pageScope === 'global' ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-setup-reset="true"
                onClick={() => pageSettings.resetSetup()}
              >
                Reset to default
              </button>
            ) : null}
          </div>
        </div>

        <div className="nf-settings-row">
          <span className="nf-settings-row-label">
            Page size
            {pageSettings.isSizeOverridden ? (
              <span
                className="nf-override-dot"
                data-page-size-override="true"
                title="This document overrides the global page size"
                aria-label="Overridden for this document"
              />
            ) : null}
          </span>
          <div className="nf-settings-control">
            <div className="nf-segmented">
              {(['A4', 'A5', 'Letter'] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  className="nf-segmented-item"
                  data-page-size-option={size}
                  aria-pressed={pageSettings.size === size}
                  onClick={() => pageSettings.setSize(size)}
                >
                  {size}
                </button>
              ))}
            </div>
            {pageScope === 'document' && pageSettings.isSizeOverridden ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-size-use-global="true"
                onClick={() => pageSettings.useGlobalSize()}
              >
                Use global
              </button>
            ) : null}
          </div>
        </div>

        <div className="nf-settings-row">
          <span className="nf-settings-row-label">
            Orientation
            {pageSettings.isOrientationOverridden ? (
              <span
                className="nf-override-dot"
                data-page-orientation-override="true"
                title="This document overrides the global orientation"
                aria-label="Overridden for this document"
              />
            ) : null}
          </span>
          <div className="nf-settings-control">
            <div className="nf-segmented">
              {(['portrait', 'landscape'] as const).map((orientation) => (
                <button
                  key={orientation}
                  type="button"
                  className="nf-segmented-item"
                  data-page-orientation-option={orientation}
                  aria-pressed={pageSettings.orientation === orientation}
                  onClick={() => pageSettings.setOrientation(orientation)}
                >
                  {orientation === 'portrait' ? 'Portrait' : 'Landscape'}
                </button>
              ))}
            </div>
            {pageScope === 'document' && pageSettings.isOrientationOverridden ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-orientation-use-global="true"
                onClick={() => pageSettings.useGlobalOrientation()}
              >
                Use global
              </button>
            ) : null}
          </div>
        </div>

        <div className="nf-margin-block" data-page-margins="true">
          <div className="nf-margin-head">
            <span className="nf-settings-row-label">
              Margins
              {marginGroupOverridden ? (
                <span
                  className="nf-override-dot"
                  data-page-margins-override="true"
                  title="This document overrides at least one margin"
                  aria-label="Overridden for this document"
                />
              ) : null}
            </span>
            <div className="nf-settings-control nf-margin-all-control">
              <label className="nf-margin-all-label" htmlFor="page-margin-all">
                All sides
              </label>
              <div className="nf-margin-input-row">
                <input
                  id="page-margin-all"
                  className="nf-input nf-margin-input"
                  type="text"
                  inputMode="decimal"
                  value={pageSettings.allSidesValue}
                  placeholder="Mixed"
                  aria-label="All sides margin in millimetres"
                  aria-invalid={marginValidation.groupError !== null ? true : undefined}
                  aria-describedby={
                    marginValidation.groupError !== null ? marginErrorId : undefined
                  }
                  data-page-margin-all="true"
                  onChange={(event) => pageSettings.setAllSides(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                    event.preventDefault();
                    stepAllSides((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 5 : 1));
                  }}
                />
                <span className="nf-margin-unit">mm</span>
              </div>
              {marginGroupOverridden ? (
                <button
                  type="button"
                  className="nf-button nf-button-quiet"
                  data-page-margins-use-global="true"
                  onClick={() => pageSettings.useGlobalMargins()}
                >
                  Use global margins
                </button>
              ) : null}
            </div>
          </div>

          <div className="nf-settings-row nf-margin-side-presets">
            <span className="nf-settings-row-label">Side margins (L / R)</span>
            <div className="nf-settings-control">
              <div className="nf-segmented" role="group" aria-label="Quick left and right margins">
                {SIDE_MARGIN_PRESETS.map((preset) => {
                  const leftVal = parseMm(pageSettings.marginDrafts.left);
                  const rightVal = parseMm(pageSettings.marginDrafts.right);
                  const active =
                    leftVal !== null &&
                    rightVal !== null &&
                    Math.abs(leftVal - rightVal) < 1e-6 &&
                    formatMm(leftVal) === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      className="nf-segmented-item"
                      data-page-side-margin-preset={preset.value}
                      aria-pressed={active}
                      onClick={() => pageSettings.setHorizontalMargins(preset.value)}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="nf-margin-grid">
            {MARGIN_KEYS.map((key) => {
              const fieldError = marginValidation.fieldErrors[key];
              const describedBy =
                [
                  fieldError === undefined ? null : `page-margin-${key}-error`,
                  marginValidation.groupError === null ? null : marginErrorId,
                ]
                  .filter((value): value is string => value !== null)
                  .join(' ') || undefined;
              return (
                <div className="nf-margin-field" key={key}>
                  <label className="nf-margin-label" htmlFor={`page-margin-${key}`}>
                    {MARGIN_LABELS[key]}
                    {pageSettings.isMarginOverridden(key) ? (
                      <span
                        className="nf-override-dot"
                        data-page-margin-override={key}
                        title={`This document overrides the ${MARGIN_LABELS[
                          key
                        ].toLowerCase()} margin`}
                        aria-label="Overridden for this document"
                      />
                    ) : null}
                  </label>
                  <div className="nf-margin-input-row">
                    <input
                      id={`page-margin-${key}`}
                      className="nf-input nf-margin-input"
                      type="text"
                      inputMode="decimal"
                      value={pageSettings.marginDrafts[key]}
                      aria-label={`${MARGIN_LABELS[key]} margin in millimetres`}
                      aria-invalid={fieldError === undefined ? undefined : true}
                      aria-describedby={describedBy}
                      data-page-margin={key}
                      onChange={(event) => pageSettings.setMargin(key, event.target.value)}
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
                    {pageScope === 'document' && pageSettings.isMarginOverridden(key) ? (
                      <button
                        type="button"
                        className="nf-icon-button nf-margin-use-global"
                        data-page-margin-use-global={key}
                        title={`Use the global ${MARGIN_LABELS[key].toLowerCase()} margin`}
                        aria-label={`Use global for the ${MARGIN_LABELS[
                          key
                        ].toLowerCase()} margin`}
                        onClick={() => pageSettings.useGlobalMargin(key)}
                      >
                        ↺
                      </button>
                    ) : null}
                  </div>
                  {fieldError === undefined ? null : (
                    <span
                      id={`page-margin-${key}-error`}
                      className="nf-margin-field-error"
                      data-page-margin-field-error={key}
                    >
                      {fieldError}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {marginValidation.groupError === null ? null : (
            <p
              id={marginErrorId}
              className="nf-settings-inline-error"
              role="alert"
              data-page-margin-error="true"
            >
              {marginValidation.groupError}
            </p>
          )}
          <p className="nf-settings-help" data-page-margins-help="true">
            Up to 100 mm per side. The content needs at least 20 mm.
          </p>
        </div>

        {pageSettings.setupError === null ? null : (
          <p
            className="nf-settings-inline-error"
            role="alert"
            data-page-setup-error="true"
          >
            {pageSettings.setupError}
          </p>
        )}
      </section>

      <section className="nf-settings-section" data-page-chrome-section="true">
        <div className="nf-settings-section-head">
          <h4 className="nf-settings-section-title">Chrome</h4>
          <div className="nf-settings-section-actions">
            {pageScope === 'document' && chromeOverridden ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-chrome-use-global="true"
                onClick={() => pageSettings.useGlobalChrome()}
              >
                Use global
              </button>
            ) : null}
            {pageScope === 'global' ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-chrome-reset="true"
                onClick={() => pageSettings.resetChrome()}
              >
                Reset to default
              </button>
            ) : null}
          </div>
        </div>

        {(['header', 'footer'] as const).map((field) => (
          <div className="nf-settings-row" key={field}>
            <span className="nf-settings-row-label">
              {field === 'header' ? 'Header' : 'Footer'}
              {pageSettings.isChromeOverridden(field) ? (
                <span
                  className="nf-override-dot"
                  data-page-chrome-override={field}
                  title={`This document overrides the global ${
                    field === 'header' ? 'header' : 'footer'
                  } source`}
                  aria-label="Overridden for this document"
                />
              ) : null}
            </span>
            <div className="nf-settings-control">
              <div className="nf-segmented">
                {CHROME_SOURCES.map((source) => (
                  <button
                    key={source}
                    type="button"
                    className="nf-segmented-item"
                    data-page-chrome-option={`${field}-${source}`}
                    aria-pressed={pageSettings.layerChrome[field] === source}
                    onClick={() => pageSettings.setChromeSource(field, source)}
                  >
                    {CHROME_SOURCE_LABELS[source]}
                  </button>
                ))}
              </div>
              {pageScope === 'document' && pageSettings.isChromeOverridden(field) ? (
                <button
                  type="button"
                  className="nf-button nf-button-quiet"
                  data-page-chrome-use-global={field}
                  onClick={() => pageSettings.useGlobalChromeField(field)}
                >
                  Use global
                </button>
              ) : null}
            </div>
          </div>
        ))}

        <div className="nf-settings-row">
          <label className="nf-settings-row-label" htmlFor="page-chrome-page-number">
            Page number
            {pageSettings.isChromeOverridden('pageNumber') ? (
              <span
                className="nf-override-dot"
                data-page-chrome-override="pageNumber"
                title="This document overrides the global page-number setting"
                aria-label="Overridden for this document"
              />
            ) : null}
          </label>
          <div className="nf-settings-control">
            <label className="nf-settings-check">
              <input
                id="page-chrome-page-number"
                type="checkbox"
                checked={pageSettings.layerChrome.pageNumber}
                data-page-chrome-page-number="true"
                onChange={(event) => pageSettings.setChromePageNumber(event.target.checked)}
              />
              <span>Show “Page N of M” at the bottom center</span>
            </label>
            {pageScope === 'document' &&
            pageSettings.isChromeOverridden('pageNumber') ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-chrome-use-global="pageNumber"
                onClick={() => pageSettings.useGlobalChromeField('pageNumber')}
              >
                Use global
              </button>
            ) : null}
          </div>
        </div>

        <p className="nf-settings-help" data-page-chrome-help="true">
          The header and footer use the note and chapter titles. The page number stays
          centered.
        </p>
      </section>

      <section className="nf-settings-section" data-page-typography-section="true">
        <div className="nf-settings-section-head">
          <h4 className="nf-settings-section-title">Typography</h4>
          <div className="nf-settings-section-actions">
            {pageScope === 'document' && themeOverridden ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-theme-use-global="true"
                onClick={() => pageSettings.useGlobalTheme()}
              >
                Use global
              </button>
            ) : null}
            {pageScope === 'global' ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-theme-reset="true"
                onClick={() => pageSettings.resetTheme()}
              >
                Reset to default
              </button>
            ) : null}
          </div>
        </div>

        <div className="nf-settings-row">
          <span className="nf-settings-row-label">
            Preset
            {pageSettings.isPresetOverridden ? (
              <span
                className="nf-override-dot"
                data-page-preset-override="true"
                title="This document overrides the global preset"
                aria-label="Overridden for this document"
              />
            ) : null}
          </span>
          <div className="nf-settings-control">
            <div className="nf-segmented">
              {(['compact', 'comfortable', 'custom'] as const).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="nf-segmented-item"
                  data-page-preset-option={preset}
                  aria-pressed={pageSettings.preset === preset}
                  onClick={() => pageSettings.requestPreset(preset)}
                >
                  {PRESET_LABELS[preset]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {pageSettings.presetWarning === null ? null : (
          <div
            className="nf-settings-warning"
            role="alert"
            data-page-preset-warning="true"
          >
            <p>
              Switch to {PRESET_LABELS[pageSettings.presetWarning]} and replace the custom
              values in this layer?
            </p>
            <div className="nf-dialog-inline-actions">
              <button
                type="button"
                className="nf-button"
                data-page-preset-confirm="true"
                onClick={() => pageSettings.confirmPresetSwitch()}
              >
                Switch and replace
              </button>
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-preset-cancel="true"
                onClick={() => pageSettings.cancelPresetSwitch()}
              >
                Keep custom values
              </button>
            </div>
          </div>
        )}

        <div
          className="nf-settings-row"
          data-page-density-section="true"
          data-override={pageSettings.isDensityOverridden ? 'true' : 'false'}
        >
          <label className="nf-settings-row-label" htmlFor="page-density-slider">
            Page density
            {pageSettings.isDensityOverridden ? (
              <span
                className="nf-override-dot"
                data-page-density-override="true"
                title="This document overrides the global density"
                aria-label="Overridden for this document"
              />
            ) : null}
          </label>
          <div className="nf-settings-control nf-density-row">
            <input
              id="page-density-slider"
              type="range"
              className="nf-range"
              min={densityRange.min}
              max={densityRange.max}
              step={densityRange.step}
              value={pageSettings.densityPercent}
              aria-label="Page density"
              aria-valuetext={`${pageSettings.densityPercent}%`}
              data-page-density-slider="true"
              onChange={(event) => pageSettings.queueDensity(Number(event.target.value))}
            />
            <span className="nf-density-value" data-page-density-value="true">
              {pageSettings.densityPercent}%
            </span>
            {pageScope === 'document' ? (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-density-use-global="true"
                disabled={!documentAvailable || !pageSettings.isDensityOverridden}
                onClick={() => pageSettings.useGlobalDensity()}
              >
                Use global
              </button>
            ) : (
              <button
                type="button"
                className="nf-button nf-button-quiet"
                data-page-density-reset="true"
                disabled={pageSettings.densityPercent === 100}
                onClick={() => pageSettings.queueDensity(100)}
              >
                Reset
              </button>
            )}
          </div>
        </div>
        <p className="nf-settings-help" data-page-density-note="true">
          {pageScope === 'document'
            ? `This note uses ${pageSettings.densityPercent}% for Page and PDF.`
            : 'Density for notes without their own setting.'}
        </p>
        <p className="nf-settings-help" data-page-density-tail="true">
          60–70% is densest; 80% and up keeps larger type.
        </p>
        <AdvancedTypographyFields controller={pageSettings} />
      </section>

      <PageLayoutSection controller={pageSettings} />
    </>
  );

  return (
    <>
      <h3 className="nf-settings-page-title">Page</h3>
      <p className="nf-settings-page-description">
        Page settings for this note and the app default.
      </p>
      {globalPage}
    </>
  );
}
