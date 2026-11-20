import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  codeFontStack,
  normalizePageSettings,
  type NoteDocument,
  type PageSettings,
} from '@noteforest/layout';
import { createDomPageMeasurement } from '../src/renderer/src/page/measurement';

/**
 * C-06: `styles.css` hardcodes `:root { --mono-font: "JetBrains Mono", ... }`
 * and `print.html` loads that stylesheet. The measurement host must publish the
 * code font the user selected before it measures, otherwise `System Mono` code
 * is measured in JetBrains Mono and printed in System Mono.
 */

class FakeStyle {
  private readonly values = new Map<string, string>();

  setProperty(name: string, value: string): void {
    this.values.set(name, value);
  }

  getPropertyValue(name: string): string {
    return this.values.get(name) ?? '';
  }
}

class FakeElement {
  className = '';
  readonly style = new FakeStyle();
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parent: FakeElement | null = null;

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    const parent = this.parent;
    if (parent === null) return;
    const index = parent.children.indexOf(this);
    if (index >= 0) parent.children.splice(index, 1);
    this.parent = null;
  }
}

interface FakeDom {
  body: FakeElement;
  documentElement: FakeElement;
  restore: () => void;
}

function installFakeDom(): FakeDom {
  const body = new FakeElement();
  const documentElement = new FakeElement();
  const fakeDocument = {
    body,
    documentElement,
    createElement: () => new FakeElement(),
  };
  const original = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = fakeDocument;
  return {
    body,
    documentElement,
    restore: () => {
      (globalThis as { document?: unknown }).document = original;
    },
  };
}

function emptyDocument(): NoteDocument {
  return {
    schemaVersion: 2,
    id: 'code-font-fixture',
    title: 'Code font fixture',
    revision: 1,
    blocks: {},
    anchors: {},
    branches: {},
    chapters: [],
    assets: {},
  };
}

const A4: PageSettings = normalizePageSettings({
  setup: {
    size: 'A4',
    orientation: 'portrait',
    margins: { top: 12, right: 12, bottom: 12, left: 12 },
  },
});

let dom: FakeDom | null = null;

afterEach(() => {
  dom?.restore();
  dom = null;
});

describe('page measurement code font (C-06)', () => {
  it('publishes the selected code font on the measurement host', () => {
    dom = installFakeDom();
    const measurement = createDomPageMeasurement(
      emptyDocument(),
      {},
      A4,
      'system-mono',
    );
    try {
      const host = measurement.measurementHost;
      expect(host.style.getPropertyValue('--mono-font')).toBe(codeFontStack('system-mono'));
      // The stylesheet stack must not survive on the host that measured.
      expect(host.style.getPropertyValue('--mono-font')).not.toBe(codeFontStack('jetbrains'));
    } finally {
      measurement.dispose();
    }
    expect(dom.body.children).toHaveLength(0);
  });

  it('keeps the product code font when JetBrains Mono is selected', () => {
    dom = installFakeDom();
    const measurement = createDomPageMeasurement(emptyDocument(), {}, A4, 'jetbrains');
    try {
      expect(measurement.measurementHost.style.getPropertyValue('--mono-font')).toBe(
        codeFontStack('jetbrains'),
      );
    } finally {
      measurement.dispose();
    }
  });
});

describe('print entry code font wiring (C-06)', () => {
  const entrySource = readFileSync(
    new URL('../src/renderer/src/print/entry.tsx', import.meta.url),
    'utf8',
  );

  it('publishes --mono-font on the document root before measuring', () => {
    const publishAt = entrySource.indexOf("document.documentElement.style.setProperty(");
    const monoAt = entrySource.indexOf("'--mono-font'", publishAt);
    const stackAt = entrySource.indexOf('codeFontStack(snapshot.codeFont)', publishAt);
    const prepareAt = entrySource.indexOf('await measurement.prepare(');
    expect(publishAt).toBeGreaterThan(-1);
    expect(monoAt).toBeGreaterThan(publishAt);
    expect(stackAt).toBeGreaterThan(monoAt);
    expect(prepareAt).toBeGreaterThan(stackAt);
  });

  it('measures with the snapshot code font', () => {
    const call = entrySource.slice(entrySource.indexOf('createDomPageMeasurement('));
    const callEnd = call.indexOf(');');
    expect(call.slice(0, callEnd)).toContain('snapshot.codeFont');
  });
});

describe('page model code font wiring (C-06)', () => {
  const hookSource = readFileSync(
    new URL('../src/renderer/src/page/usePageModel.ts', import.meta.url),
    'utf8',
  );

  it('measures with the settings code font so Page and PDF share one stack', () => {
    const call = hookSource.slice(hookSource.indexOf('createDomPageMeasurement('));
    expect(call.slice(0, call.indexOf(');'))).toContain('codeFont');
  });
});
