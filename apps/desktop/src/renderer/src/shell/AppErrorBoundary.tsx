import { Component, type ErrorInfo, type ReactNode } from 'react';
import { flushOpenDocuments } from '../App';
import { flushMarkdownFiles } from '../markdown/markdown-save';

export interface AppErrorBoundaryProps {
  children: ReactNode;
  onFlushDocuments?: () => ReturnType<typeof flushOpenDocuments>;
  onFlushMarkdown?: () => ReturnType<typeof flushMarkdownFiles>;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

/**
 * Top-level React ErrorBoundary around `<App />`.
 *
 * When an uncaught render error unmounts `<App />`, its `onRequestFlush` IPC
 * listener unmounts with it. This boundary catches the error, immediately
 * flushes open documents in the background, keeps a fallback flush listener
 * registered so quitting never hangs on a 2500 ms save timeout, and shows a
 * recovery screen to remount the editor or reload the window.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = { error: null };

  private offFlush: (() => void) | null = null;
  private offMarkdownSave: (() => void) | null = null;

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[NoteForest] Uncaught render error:', error, info.componentStack);
    this.registerFallbackFlush();
    const flushDocs = this.props.onFlushDocuments ?? flushOpenDocuments;
    void flushDocs().catch(() => undefined);
  }

  override componentWillUnmount(): void {
    this.clearFallbackFlush();
  }

  private registerFallbackFlush(): void {
    this.clearFallbackFlush();
    const api = typeof window !== 'undefined' ? window.noteforest : undefined;
    if (api === undefined) return;
    const flushDocs = this.props.onFlushDocuments ?? flushOpenDocuments;
    const flushMd = this.props.onFlushMarkdown ?? flushMarkdownFiles;
    if (typeof api.onRequestFlush === 'function') {
      this.offFlush = api.onRequestFlush(() => flushDocs());
    }
    if (typeof api.onRequestMarkdownSave === 'function') {
      this.offMarkdownSave = api.onRequestMarkdownSave(() => flushMd());
    }
  }

  private clearFallbackFlush(): void {
    this.offFlush?.();
    this.offFlush = null;
    this.offMarkdownSave?.();
    this.offMarkdownSave = null;
  }

  private handleReset = (): void => {
    this.clearFallbackFlush();
    this.setState({ error: null });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;

    return (
      <div
        role="alert"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100vw',
          height: '100vh',
          padding: '24px',
          background: 'var(--bg, #14171c)',
          color: 'var(--text-1, #e8ecf2)',
          fontFamily: 'var(--ui-font, Inter, system-ui, sans-serif)',
        }}
      >
        <div
          style={{
            maxWidth: '460px',
            width: '100%',
            padding: '24px',
            borderRadius: '12px',
            background: 'var(--surface, #1d2128)',
            border: '1px solid var(--border, rgba(255, 255, 255, 0.12))',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.35)',
          }}
        >
          <h1 style={{ margin: '0 0 8px', fontSize: '18px', fontWeight: 600 }}>
            Something went wrong
          </h1>
          <p
            style={{
              margin: '0 0 16px',
              fontSize: '13px',
              lineHeight: 1.55,
              color: 'var(--text-2, #a8b2c2)',
            }}
          >
            NoteForest hit an unexpected display error. Your open notes were saved in the
            background. You can retry without restarting, or reload the window.
          </p>
          {error.message.length > 0 ? (
            <pre
              style={{
                margin: '0 0 18px',
                padding: '10px 12px',
                borderRadius: '8px',
                background: 'var(--bg, #14171c)',
                border: '1px solid var(--border, rgba(255, 255, 255, 0.08))',
                color: 'var(--text-2, #a8b2c2)',
                fontFamily: 'var(--code-font, monospace)',
                fontSize: '12px',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: '140px',
                overflowY: 'auto',
              }}
            >
              {error.message}
            </pre>
          ) : null}
          <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                padding: '7px 14px',
                borderRadius: '7px',
                border: '1px solid var(--border, rgba(255, 255, 255, 0.16))',
                background: 'transparent',
                color: 'var(--text-1, #e8ecf2)',
                fontSize: '13px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Reload window
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              style={{
                padding: '7px 14px',
                borderRadius: '7px',
                border: 'none',
                background: 'var(--accent, #e09145)',
                color: '#14171c',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
}
