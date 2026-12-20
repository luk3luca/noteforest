/**
 * Sidebar Search (`docs/design/find-bar.md` §3, `docs/design/sidebar.md` §3–§6).
 *
 * The browsing presentation of the one find surface: the same query, result
 * set and current occurrence as the canvas-header cluster, rendered as the blocks
 * where the word appears. Results follow the document reading order and group
 * by chapter, then block; every row is one **occurrence** with a two-line
 * snippet around the match, so a block with three matches shows three rows.
 *
 * The engine owns what matches and where (`lib/find.ts`); this view only splits
 * the engine's snippet at the match (`lib/find-snippet.ts`). Clicking a row
 * makes it current, and the shared controller moves the note or the page there.
 *
 * The section replaces the Outline while active and returns to the section it
 * came from when closed (`closeSearchSection`).
 *
 * S1: chapters collapse like the Health groups (left chevron, same 28 px row,
 * count kept while closed) and the results are a `tree`: the chapter is a
 * level-1 `treeitem` with `aria-expanded`, an occurrence is a level-2
 * `treeitem`. The input stays the combobox that owns the focus and moves
 * `aria-activedescendant` between occurrences. The collapse state is
 * component-local: the section unmounts when the tab changes, a new query
 * reopens everything, and nothing is persisted.
 */

import { ChevronRight, Replace, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Chapter, Document } from '@noteforest/core';
import type { LibrarySearchHit } from '../../../shared/api';
import { getRuntime, useRuntime } from '../state/registry';
import { currentFindResult, useShell } from '../state/shell';
import type { DocumentRuntime } from '../state/runtime';
import { findNext, findPrevious, navigateToFindResult, openPath } from '../actions';
import { editingEnabledFor } from '../lib/editability';
import { normalizeFindQuery, replaceInDocument, type FindResult } from '../lib/find';
import { snippetParts } from '../lib/find-snippet';
import { isMarkdownPath } from '../../../shared/markdown';

interface SearchRow {
  result: FindResult;
  index: number;
}

interface SearchBlockGroup {
  key: string;
  /** A real block label, or `Chapter title` for a chapter hit; null otherwise. */
  title: string | null;
  rows: SearchRow[];
}

interface SearchChapterGroup {
  key: string;
  label: string;
  /** Occurrences shown under this chapter rule. */
  count: number;
  blocks: SearchBlockGroup[];
}

/** The chapter's own heading, prefixed with its position in the note. */
function chapterLabel(chapter: Chapter | undefined, index: number): string {
  const position = index < 0 ? null : index + 1;
  const title = chapter?.title ?? '';
  if (title.length === 0) {
    return position === null ? 'Document' : `Chapter ${position}`;
  }
  return position === null ? title : `Chapter ${position} · ${title}`;
}

/**
 * Reading-order results grouped by chapter, then by block. Groups are built in
 * first-seen order, which is the engine's document order. Only a **real** block
 * label becomes a heading: the first content line is never promoted to a title
 * (F3), so an unlabelled block shows its occurrence cards directly under the
 * chapter rule.
 */
function groupResults(document: Document, results: readonly FindResult[]): SearchChapterGroup[] {
  const chapters = new Map<string, SearchChapterGroup>();
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result === undefined) continue;
    const chapterKey = result.chapterId ?? 'document';
    let chapter = chapters.get(chapterKey);
    if (chapter === undefined) {
      const position = document.chapters.findIndex((entry) => entry.id === result.chapterId);
      chapter = {
        key: chapterKey,
        label: chapterLabel(document.chapters[position], position),
        count: 0,
        blocks: [],
      };
      chapters.set(chapterKey, chapter);
    }
    chapter.count += 1;
    const blockKey = result.blockId ?? `chapter-title:${chapterKey}`;
    let block = chapter.blocks.find((entry) => entry.key === blockKey);
    if (block === undefined) {
      const owner = result.blockId === null ? undefined : document.blocks[result.blockId];
      const label =
        typeof owner?.label === 'string' && owner.label.trim().length > 0
          ? owner.label
          : null;
      block = {
        key: blockKey,
        title: result.blockId === null ? 'Chapter title' : label,
        rows: [],
      };
      chapter.blocks.push(block);
    }
    block.rows.push({ result, index });
  }
  return [...chapters.values()];
}

function snippetMono(result: FindResult): boolean {
  return result.field === 'code' || result.field === 'formula';
}

function Snippet({
  result,
  query,
  wholeWord,
}: {
  result: FindResult;
  query: string;
  wholeWord: boolean;
}): JSX.Element {
  const parts = snippetParts(result.snippet, query, result.snippetStart, wholeWord);
  return (
    <span
      className={
        snippetMono(result) ? 'nf-search-snippet nf-search-snippet-mono' : 'nf-search-snippet'
      }
    >
      {parts.lead ? <span className="nf-search-ell">…</span> : null}
      {parts.before}
      {parts.match.length === 0 ? null : <b className="nf-search-match">{parts.match}</b>}
      {parts.after}
      {parts.trail ? <span className="nf-search-ell">…</span> : null}
    </span>
  );
}

function jumpTo(runtime: DocumentRuntime, result: FindResult, index: number): void {
  const state = useShell.getState();
  if (state.findIndex === index) {
    // Clicking the current row again still reveals it (the controller only
    // navigates when the current occurrence changes).
    navigateToFindResult(runtime, result);
    return;
  }
  state.setFindIndex(index);
}

/** The chapter key an occurrence belongs to; the document group when it has none. */
function chapterKeyOf(result: FindResult | undefined): string | null {
  if (result === undefined) return null;
  return result.chapterId ?? 'document';
}

export function SearchSection(): JSX.Element {
  const activePath = useShell((state) => state.activeTab);
  const { runtime } = useRuntime(activePath);
  const query = useShell((state) => state.findQuery);
  const setFindQuery = useShell((state) => state.setFindQuery);
  const wholeWord = useShell((state) => state.findWholeWord);
  const setFindWholeWord = useShell((state) => state.setFindWholeWord);
  const results = useShell((state) => state.findResults);
  const truncated = useShell((state) => state.findTruncated);
  const currentIndex = useShell((state) => state.findIndex);
  const currentResult = useShell((state) => currentFindResult(state));
  const current = currentResult?.id ?? null;
  const closeSearchSection = useShell((state) => state.closeSearchSection);

  // Chapter collapse is per-session and component-local (design §6): the
  // section unmounts when the tab changes, so nothing is stored or persisted.
  const [closedChapters, setClosedChapters] = useState<ReadonlySet<string>>(() => new Set());
  const [scope, setScope] = useState<'note' | 'library'>('note');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceText, setReplaceText] = useState('');
  const [libraryHits, setLibraryHits] = useState<LibrarySearchHit[]>([]);
  const [libraryTruncated, setLibraryTruncated] = useState(false);
  const [librarySearching, setLibrarySearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const view = useShell((state) => (runtime === null ? undefined : state.viewByDoc[runtime.packagePath]));
  const editingEnabled = editingEnabledFor(runtime, view);

  useEffect(() => {
    if (scope !== 'library') return undefined;
    const trimmed = normalizeFindQuery(query);
    if (trimmed.length === 0) {
      setLibraryHits([]);
      setLibraryTruncated(false);
      setLibrarySearching(false);
      return undefined;
    }
    let cancelled = false;
    setLibrarySearching(true);
    const timer = window.setTimeout(() => {
      void window.noteforest
        .searchLibrary({ query: trimmed, wholeWord })
        .then((res) => {
          if (cancelled) return;
          setLibraryHits(res.hits);
          setLibraryTruncated(res.truncated);
          setLibrarySearching(false);
        })
        .catch(() => {
          if (cancelled) return;
          setLibraryHits([]);
          setLibraryTruncated(false);
          setLibrarySearching(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scope, query, wholeWord]);

  const libraryGroups = useMemo(() => {
    const byDoc = new Map<string, { title: string; path: string; hits: LibrarySearchHit[] }>();
    for (const hit of libraryHits) {
      const existing = byDoc.get(hit.packagePath);
      if (existing !== undefined) existing.hits.push(hit);
      else byDoc.set(hit.packagePath, { title: hit.documentTitle, path: hit.packagePath, hits: [hit] });
    }
    return [...byDoc.values()];
  }, [libraryHits]);

  const markdown = activePath !== null && isMarkdownPath(activePath);
  const searchable = runtime !== null;
  const normalized = normalizeFindQuery(query);
  const groups = useMemo(
    () => (runtime === null ? [] : groupResults(runtime.document, results)),
    [runtime?.document, results],
  );

  // A query change reopens every chapter: results are transient.
  const lastQuery = useRef(query);
  useEffect(() => {
    if (lastQuery.current === query) return;
    lastQuery.current = query;
    setClosedChapters((previous) => (previous.size === 0 ? previous : new Set()));
  }, [query]);

  // Navigating into a closed chapter opens it (the toolbar's ↵/arrows, ⌘G, or a
  // row click), the same rule as the Continuous editor expanding a block.
  const currentChapter = chapterKeyOf(results[currentIndex]);
  useEffect(() => {
    if (currentChapter === null) return;
    setClosedChapters((previous) => {
      if (!previous.has(currentChapter)) return previous;
      const next = new Set(previous);
      next.delete(currentChapter);
      return next;
    });
  }, [currentChapter]);

  // The current occurrence can move from the canvas-header cluster: keep the filled
  // row in view without touching focus.
  useEffect(() => {
    if (current === null) return;
    const row = document.querySelector<HTMLElement>(
      '[data-sidebar-panel="search"] [data-search-current="true"]',
    );
    row?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const toggleChapter = (key: string): void => {
    setClosedChapters((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        closeSearchSection();
        return;
      case 'Enter':
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) findPrevious();
        else findNext();
        return;
      case 'ArrowDown':
        event.preventDefault();
        findNext();
        return;
      case 'ArrowUp':
        event.preventDefault();
        findPrevious();
        return;
      case 'Home':
        event.preventDefault();
        useShell.getState().firstFind();
        return;
      case 'End':
        event.preventDefault();
        useShell.getState().lastFind();
        return;
      default:
        return;
    }
  };

  // Zero already says `No results`; the empty-state line below would repeat it.
  const countLabel =
    scope === 'library'
      ? librarySearching
        ? 'Searching…'
        : libraryHits.length === 0
          ? 'No results'
          : `${libraryHits.length}${libraryTruncated ? '+' : ''} hits`
      : results.length === 0
        ? 'No results'
        : `${currentIndex + 1} of ${results.length}${truncated ? '+' : ''}`;

  // A closed chapter unmounts its rows, so the pointer must not name a row that
  // is not in the DOM: the input keeps the query, the toggle reopens the group
  // and the current occurrence becomes the active descendant again.
  const currentHidden = currentChapter !== null && closedChapters.has(currentChapter);
  const activeDescendant =
    currentIndex < 0 || results.length === 0 || currentHidden
      ? undefined
      : `nf-search-row-${currentIndex}`;

  return (
    <section className="nf-sidebar-section nf-search-section" aria-label="Search">
      <div className="nf-section-head nf-search-head">
        <span className="nf-section-title nf-search-title">Search</span>
        <span
          className="nf-section-count nf-search-count"
          aria-live="polite"
          data-search-count={results.length}
          data-search-truncated={truncated ? 'true' : undefined}
        >
          {countLabel}
        </span>
        <button
          type="button"
          className="nf-whole-word"
          aria-label="Match whole words"
          aria-pressed={wholeWord}
          title="Match whole words"
          data-search-whole-word="true"
          onClick={() => setFindWholeWord(!wholeWord)}
        >
          ab
        </button>
        {scope === 'note' && editingEnabled ? (
          <button
            type="button"
            className="nf-icon-button"
            aria-label="Toggle replace"
            aria-pressed={replaceOpen}
            title="Replace in note"
            data-search-replace-toggle="true"
            onClick={() => setReplaceOpen((open) => !open)}
          >
            <Replace size={13} strokeWidth={1.6} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="nf-icon-button"
          data-search-close="true"
          aria-label="Close search"
          title="Close search (Esc)"
          onClick={() => closeSearchSection()}
        >
          <X size={13} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </div>
      <div className="nf-search-scope" role="tablist" aria-label="Search scope">
        <button
          type="button"
          role="tab"
          aria-selected={scope === 'note'}
          className={scope === 'note' ? 'nf-search-scope-tab nf-search-scope-tab-active' : 'nf-search-scope-tab'}
          data-search-scope="note"
          onClick={() => setScope('note')}
        >
          This note
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={scope === 'library'}
          className={scope === 'library' ? 'nf-search-scope-tab nf-search-scope-tab-active' : 'nf-search-scope-tab'}
          data-search-scope="library"
          onClick={() => setScope('library')}
        >
          Library
        </button>
      </div>
      <div className="nf-search-field">
        <Search size={13} strokeWidth={1.5} aria-hidden="true" />
        <input
          ref={inputRef}
          data-search-input="true"
          type="text"
          value={query}
          placeholder={scope === 'library' ? 'Search all notes' : 'Search this note'}
          aria-label={scope === 'library' ? 'Search all notes' : 'Search this note'}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={scope === 'library' || searchable}
          aria-controls="nf-search-results"
          aria-activedescendant={scope === 'note' ? activeDescendant : undefined}
          autoComplete="off"
          spellCheck={false}
          disabled={scope === 'note' && !searchable}
          onChange={(event) => setFindQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      {scope === 'note' && replaceOpen && editingEnabled && searchable ? (
        <div className="nf-search-replace-row" data-search-replace-row="true">
          <input
            type="text"
            className="nf-search-replace-input"
            data-search-replace-input="true"
            value={replaceText}
            placeholder="Replace with"
            aria-label="Replace with"
            onChange={(event) => setReplaceText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (
                  runtime === null ||
                  normalized.length === 0 ||
                  currentResult?.blockId === null ||
                  currentResult?.blockId === undefined
                ) {
                  return;
                }
                const changes = replaceInDocument(runtime.document, query, replaceText, {
                  wholeWord,
                  targetBlockId: currentResult.blockId,
                  limit: 1,
                });
                void runtime.replaceInBlocks(changes);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                setReplaceOpen(false);
              }
            }}
          />
          <button
            type="button"
            className="nf-search-replace-button"
            data-search-replace-one="true"
            disabled={
              runtime === null ||
              normalized.length === 0 ||
              currentResult?.blockId === null ||
              currentResult?.blockId === undefined
            }
            onClick={() => {
              if (runtime === null) return;
              const target = currentResult?.blockId;
              if (target === null || target === undefined) return;
              const changes = replaceInDocument(runtime.document, query, replaceText, {
                wholeWord,
                targetBlockId: target,
                limit: 1,
              });
              void runtime.replaceInBlocks(changes);
            }}
          >
            Replace
          </button>
          <button
            type="button"
            className="nf-search-replace-button"
            data-search-replace-all="true"
            disabled={runtime === null || normalized.length === 0 || results.length === 0}
            onClick={() => {
              if (runtime === null) return;
              const changes = replaceInDocument(runtime.document, query, replaceText, {
                wholeWord,
              });
              void runtime.replaceInBlocks(changes);
            }}
          >
            All
          </button>
        </div>
      ) : null}
      {scope === 'library' ? (
        <div className="nf-search-results" id="nf-search-results" role="tree" aria-label="Library search results" data-search-library-results="true">
          {normalizeFindQuery(query).length === 0 ? (
            <p className="nf-empty-line">Type to search all notes in the library.</p>
          ) : libraryGroups.length === 0 && !librarySearching ? (
            <p className="nf-empty-line">No matching notes.</p>
          ) : (
            libraryGroups.map((group) => (
              <div key={group.path} className="nf-sidebar-group nf-search-group" role="treeitem" aria-expanded="true">
                <div className="nf-search-group-row">
                  <span className="nf-search-group-label">{group.title}</span>
                  <span className="nf-search-chapter-count">{group.hits.length}</span>
                </div>
                <div className="nf-search-block">
                  {group.hits.map((hit, idx) => (
                    <button
                      key={`${hit.packagePath}:${hit.blockId ?? 'doc'}:${idx}`}
                      type="button"
                      className="nf-result-row nf-search-row"
                      data-library-search-hit={hit.packagePath}
                      onClick={() => {
                        void openPath(hit.packagePath).then(() => {
                          if (hit.blockId !== null) {
                            getRuntime(hit.packagePath)?.focusBlock(hit.blockId, { scroll: true });
                          }
                        });
                      }}
                    >
                      <span className="nf-search-snippet">
                        {hit.snippet.slice(0, hit.matchStart)}
                        <b className="nf-search-match">{hit.snippet.slice(hit.matchStart, hit.matchEnd)}</b>
                        {hit.snippet.slice(hit.matchEnd)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      ) : !searchable ? (
        <p className="nf-empty-line" data-search-no-document="true">
          {markdown ? 'Search is available in notes.' : 'Open a note to search.'}
        </p>
      ) : (
        <>
          {normalized.length === 0 && results.length === 0 ? (
            <p className="nf-empty-line" data-search-idle="true">
              Type to search this note.
            </p>
          ) : null}
          <div
            className="nf-search-results"
            id="nf-search-results"
            role="tree"
            aria-label="Search results"
            data-search-results="true"
          >
            {groups.map((chapter) => {
              const open = !closedChapters.has(chapter.key);
              return (
                <div
                  key={chapter.key}
                  className="nf-sidebar-group nf-search-group"
                  role="none"
                  data-search-chapter={chapter.key}
                  data-search-chapter-open={open ? 'true' : 'false'}
                >
                  <button
                    type="button"
                    role="treeitem"
                    aria-level={1}
                    aria-expanded={open}
                    className="nf-search-group-row"
                    data-search-chapter-toggle={chapter.key}
                    title={open ? `Collapse ${chapter.label}` : `Expand ${chapter.label}`}
                    onClick={() => toggleChapter(chapter.key)}
                  >
                    <span className="nf-search-group-chevron" aria-hidden="true">
                      <ChevronRight
                        size={12}
                        strokeWidth={1.5}
                        className={open ? 'nf-chevron-open' : ''}
                      />
                    </span>
                    <span className="nf-search-group-label" data-search-group-label="true">
                      {chapter.label}
                    </span>
                    <span
                      className="nf-search-chapter-count"
                      data-search-chapter-count={chapter.count}
                    >
                      {chapter.count}
                    </span>
                  </button>
                  {open ? (
                    <div role="group">
                      {chapter.blocks.map((block) => (
                        <div
                          key={block.key}
                          className="nf-search-block"
                          data-search-block={block.key}
                          {...(block.title === null
                            ? {}
                            : { role: 'group', 'aria-label': block.title })}
                        >
                          {block.title === null ? null : (
                            <div className="nf-search-block-title" data-search-block-title="true">
                              {block.title}
                            </div>
                          )}
                          {block.rows.map((row) => (
                            <button
                              key={row.result.id}
                              type="button"
                              role="treeitem"
                              aria-level={2}
                              id={`nf-search-row-${row.index}`}
                              className="nf-result-row nf-search-row"
                              aria-selected={row.result.id === current}
                              tabIndex={-1}
                              data-search-row={row.index}
                              data-search-current={row.result.id === current ? 'true' : undefined}
                              data-current={row.result.id === current ? 'true' : undefined}
                              data-search-kind={row.result.kind}
                              data-search-field={row.result.field}
                              title={row.result.snippet}
                              onClick={() => {
                                if (runtime !== null) jumpTo(runtime, row.result, row.index);
                              }}
                            >
                              <Snippet result={row.result} query={query} wholeWord={wholeWord} />
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          {truncated ? (
            <p className="nf-empty-line" data-search-truncated-note="true">
              Refine the search
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
