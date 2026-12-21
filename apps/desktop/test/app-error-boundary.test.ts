import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary } from '../src/renderer/src/shell/AppErrorBoundary';

describe('AppErrorBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('derives error state and renders recovery UI when an error is caught', () => {
    const derived = AppErrorBoundary.getDerivedStateFromError(new Error('Rendered boom'));
    expect(derived.error?.message).toBe('Rendered boom');

    const boundary = new AppErrorBoundary({
      children: createElement('div', null, 'Healthy editor'),
    });
    expect(renderToStaticMarkup(createElement('div', null, boundary.render()))).toContain(
      'Healthy editor',
    );

    boundary.state = derived;
    const html = renderToStaticMarkup(createElement('div', null, boundary.render()));
    expect(html).toContain('role="alert"');
    expect(html).toContain('Something went wrong');
    expect(html).toContain('Rendered boom');
    expect(html).toContain('Try again');
    expect(html).toContain('Reload window');
  });

  it('flushes open documents immediately on catch and keeps IPC flush alive until unmount', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let registeredFlush: (() => Promise<unknown>) | null = null;
    const offFlush = vi.fn();
    const offMd = vi.fn();

    vi.stubGlobal('window', {
      noteforest: {
        onRequestFlush: vi.fn((cb: () => Promise<unknown>) => {
          registeredFlush = cb;
          return offFlush;
        }),
        onRequestMarkdownSave: vi.fn(() => offMd),
      },
    });

    const flushDocs = vi.fn(async () => ({ ok: true as const }));
    const flushMd = vi.fn(async () => ({ ok: true as const }));

    const boundary = new AppErrorBoundary({
      children: null,
      onFlushDocuments: flushDocs,
      onFlushMarkdown: flushMd,
    });
    boundary.componentDidCatch(new Error('Crash'), { componentStack: '\n  in FindBar' });

    expect(flushDocs).toHaveBeenCalledTimes(1);
    expect(registeredFlush).not.toBeNull();

    // Main process requesting a flush while crashed still succeeds instead of timing out.
    const result = await registeredFlush!();
    expect(result).toEqual({ ok: true });
    expect(flushDocs).toHaveBeenCalledTimes(2);

    boundary.componentWillUnmount();
    expect(offFlush).toHaveBeenCalledTimes(1);
    expect(offMd).toHaveBeenCalledTimes(1);
  });
});
