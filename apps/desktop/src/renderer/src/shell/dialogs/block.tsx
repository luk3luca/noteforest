// Dialog family extracted from Dialogs.tsx (R-08b2).

import { Button, Input, ListBox, ListBoxItem } from 'react-aria-components';
import { type DocumentRuntime } from '../../state/runtime';
import { Frame } from '../DialogFrame';
import { anchorQuote, blockTitle, chapterIdOf, externalReferenceParents, subtreeIds } from '../../lib/tree';
import { errorToast } from '../../lib/toast-details';
import { report } from '../../actions';
import { toast } from 'sonner';
import { useMemo, useState } from 'react';

export function LinkReferenceDialog({
  runtime,
  sourceBlockId,
  sourceAnchorId,
  onClose,
}: {
  runtime: DocumentRuntime;
  sourceBlockId: string;
  sourceAnchorId?: string;
  onClose: () => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const document = runtime.document;
  const sourceTitle = blockTitle(document.blocks[sourceBlockId]);
  const anchorText = sourceAnchorId === undefined ? '' : anchorQuote(document, sourceAnchorId);

  const candidates = useMemo(
    () =>
      Object.keys(document.blocks)
        .filter((id) => id !== sourceBlockId)
        .map((id) => {
          const chapterId = chapterIdOf(document, id);
          const chapter = document.chapters.find((candidate) => candidate.id === chapterId);
          return {
            id,
            title: blockTitle(document.blocks[id]),
            chapter: chapter?.title ?? 'Untitled chapter',
          };
        }),
    [document, sourceBlockId],
  );

  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    if (value.length === 0) return candidates;
    return candidates.filter(
      (candidate) =>
        candidate.title.toLowerCase().includes(value) ||
        candidate.chapter.toLowerCase().includes(value),
    );
  }, [candidates, query]);

  const link = (): void => {
    if (target === null) return;
    onClose();
    void runtime
      .linkReference({
        sourceBlockId,
        ...(sourceAnchorId === undefined ? {} : { sourceAnchorId }),
        targetBlockId: target,
      })
      .then((outcome) => {
        if (!outcome.ok) {
          errorToast(outcome.message ?? 'Couldn’t add the link.', outcome.details);
          return;
        }
        if (outcome.duplicate === true) {
          toast.info('That link already exists.');
        }
      });
  };

  return (
    <Frame
      title="Link as reference"
      description="The target keeps its place. This adds a reference link."
      size="records"
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>Cancel</Button>
          <Button
            className="nf-button nf-button-primary"
            isDisabled={target === null}
            onPress={link}
          >
            Link
          </Button>
        </>
      }
    >
      <div className="nf-link-reference-source" data-link-reference-source={sourceBlockId}>
        <span className="nf-dialog-note">From</span>
        <span className="nf-link-reference-title">“{sourceTitle}”</span>
        {anchorText.length === 0 ? null : (
          <span className="nf-link-reference-anchor" data-link-reference-anchor="true">
            ↳ “{anchorText}”
          </span>
        )}
      </div>
      <label className="nf-field">
        <span className="nf-field-label">Find a block</span>
        <Input
          className="nf-input"
          autoFocus
          value={query}
          placeholder="Filter by title or chapter"
          aria-label="Filter blocks"
          data-link-reference-search="true"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {filtered.length === 0 ? (
        <p className="nf-dialog-text" data-link-reference-empty="true">
          No other block matches that filter.
        </p>
      ) : (
        <ListBox
          aria-label="Reference target"
          selectionMode="single"
          selectedKeys={target === null ? new Set() : new Set([target])}
          onSelectionChange={(keys) => {
            const next = [...keys][0];
            if (next !== undefined) setTarget(String(next));
          }}
          className="nf-listbox"
        >
          {filtered.map((candidate) => (
            <ListBoxItem
              key={candidate.id}
              id={candidate.id}
              className="nf-listbox-item"
              textValue={`${candidate.title} — ${candidate.chapter}`}
              data-link-target={candidate.id}
            >
              <span className="nf-link-target-title">{candidate.title}</span>
              <span className="nf-link-target-chapter">{candidate.chapter}</span>
            </ListBoxItem>
          ))}
        </ListBox>
      )}
    </Frame>
  );
}

export function MoveDialog({
  runtime,
  blockId,
  onClose,
}: {
  runtime: DocumentRuntime;
  blockId: string;
  onClose: () => void;
}): JSX.Element {
  const excluded = new Set(subtreeIds(runtime.document, blockId));
  const [target, setTarget] = useState('top');
  const candidates = useMemo(
    () =>
      Object.keys(runtime.document.blocks)
        .filter((id) => !excluded.has(id))
        .map((id) => ({ id, title: blockTitle(runtime.document.blocks[id]) })),
    [runtime.document, blockId],
  );
  const chapterId = chapterIdOf(runtime.document, blockId);

  return (
    <Frame
      title="Move to…"
      description="Choose a new parent. A block can’t move inside itself."
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>Cancel</Button>
          <Button
            className="nf-button nf-button-primary"
            onPress={() => {
              if (chapterId === null) return;
              onClose();
              report(
                runtime.moveBlock(
                  blockId,
                  target === 'top'
                    ? { kind: 'top-level', chapterId }
                    : { kind: 'child', parentBlockId: target },
                ),
              );
            }}
          >
            Move
          </Button>
        </>
      }
    >
      <ListBox
        aria-label="New parent"
        selectionMode="single"
        selectedKeys={new Set([target])}
        onSelectionChange={(keys) => {
          const next = [...keys][0];
          if (next !== undefined) setTarget(String(next));
        }}
        className="nf-listbox"
      >
        <ListBoxItem id="top" className="nf-listbox-item">
          Top level (chapter)
        </ListBoxItem>
        {candidates.map((candidate) => (
          <ListBoxItem key={candidate.id} id={candidate.id} className="nf-listbox-item" textValue={candidate.title}>
            {candidate.title}
          </ListBoxItem>
        ))}
      </ListBox>
    </Frame>
  );
}

export function DeleteBlockDialog({
  runtime,
  blockId,
  onClose,
}: {
  runtime: DocumentRuntime;
  blockId: string;
  onClose: () => void;
}): JSX.Element {
  const [mode, setMode] = useState<'promote' | 'delete-subtree'>('promote');
  const title = blockTitle(runtime.document.blocks[blockId]);
  const children = subtreeIds(runtime.document, blockId).length - 1;
  const references = useMemo(
    () => externalReferenceParents(runtime.document, blockId, mode),
    [runtime.document, runtime.version, blockId, mode],
  );

  return (
    <Frame
      title="Delete block"
      description="The block and its content are removed."
      size="records"
      focusSecondary
      actions={
        <>
          <Button className="nf-button" data-dialog-secondary="true" onPress={onClose}>Cancel</Button>
          <Button
            className="nf-button nf-button-danger"
            onPress={() => {
              onClose();
              report(runtime.deleteBlock(blockId, mode));
            }}
          >
            Delete
          </Button>
        </>
      }
    >
      <p className="nf-dialog-text">“{title}”</p>
      {children > 0 ? (
        <fieldset className="nf-fieldset">
          <legend className="nf-legend">What about its descendants?</legend>
          <label className="nf-radio">
            <input
              type="radio"
              name="delete-mode"
              checked={mode === 'promote'}
              onChange={() => setMode('promote')}
            />
            <span>Keep descendants as top-level blocks</span>
          </label>
          <label className="nf-radio">
            <input
              type="radio"
              name="delete-mode"
              checked={mode === 'delete-subtree'}
              onChange={() => setMode('delete-subtree')}
            />
            <span>Delete the whole subtree</span>
          </label>
        </fieldset>
      ) : null}
      {references.length > 0 ? (
        <section
          className="nf-delete-references"
          data-delete-references="true"
          data-delete-reference-count={references.length}
          aria-label="External references"
        >
          <h3 className="nf-delete-references-title">External references</h3>
          <p className="nf-dialog-text">
            {references.length === 1
              ? 'This reference link will be removed with the block. The source blocks stay.'
              : 'These reference links will be removed with the block. The source blocks stay.'}
          </p>
          <ul className="nf-delete-reference-list">
            {references.map((reference) => (
              <li
                key={reference.branchId}
                className="nf-delete-reference"
                data-delete-reference={reference.branchId}
                data-delete-reference-source={reference.sourceBlockId}
                data-delete-reference-chapter={reference.chapterId ?? ''}
                data-delete-reference-role={reference.role}
                data-delete-reference-target={reference.targetBlockId}
              >
                <span className="nf-delete-reference-source">{reference.sourceTitle}</span>
                <span className="nf-delete-reference-meta">
                  {reference.chapterTitle} ·{' '}
                  {reference.role === 'reference' ? 'Reference' : 'Primary'}
                  {reference.label === undefined ? '' : ` · ${reference.label}`}
                </span>
                <span className="nf-delete-reference-target">→ {reference.targetTitle}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Frame>
  );
}

export function RenameDialog({
  title,
  initial,
  placeholder,
  onClose,
  onSave,
}: {
  title: string;
  initial: string;
  placeholder?: string;
  onClose: () => void;
  onSave: (value: string) => void;
}): JSX.Element {
  const [value, setValue] = useState(initial);
  return (
    <Frame
      title={title}
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>Cancel</Button>
          <Button
            className="nf-button nf-button-primary"
            onPress={() => {
              onClose();
              onSave(value);
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <label className="nf-field">
        <span className="nf-field-label">Name</span>
        <Input
          className="nf-input"
          autoFocus
          value={value}
          placeholder={placeholder ?? 'Title'}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              onClose();
              onSave(value);
            }
          }}
        />
      </label>
    </Frame>
  );
}

export function DeleteChapterDialog({
  runtime,
  chapterId,
  onClose,
}: {
  runtime: DocumentRuntime;
  chapterId: string;
  onClose: () => void;
}): JSX.Element {
  const chapters = runtime.document.chapters;
  const chapterIndex = chapters.findIndex((candidate) => candidate.id === chapterId);
  const chapter = chapterIndex >= 0 ? chapters[chapterIndex] : undefined;
  const otherChapters = chapters.filter((candidate) => candidate.id !== chapterId);
  const defaultTarget =
    (chapterIndex > 0 ? chapters[chapterIndex - 1]?.id : otherChapters[0]?.id) ?? '';
  const [mode, setMode] = useState<'move-to-chapter' | 'delete-blocks'>('move-to-chapter');
  const [targetChapterId, setTargetChapterId] = useState(defaultTarget);
  const blockCount = chapter?.topLevelBlockIds.length ?? 0;
  const title = chapter?.title?.trim() || 'Untitled chapter';
  const canDelete = chapter !== undefined && otherChapters.length > 0;

  return (
    <Frame
      title="Delete chapter"
      description={
        blockCount > 0
          ? 'Choose what happens to the blocks in this chapter.'
          : 'This empty chapter will be removed.'
      }
      size="records"
      focusSecondary
      actions={
        <>
          <Button className="nf-button" data-dialog-secondary="true" onPress={onClose}>
            Cancel
          </Button>
          <Button
            className="nf-button nf-button-danger"
            isDisabled={!canDelete || (blockCount > 0 && mode === 'move-to-chapter' && targetChapterId.length === 0)}
            onPress={() => {
              onClose();
              if (blockCount === 0) {
                report(runtime.deleteChapter(chapterId, { kind: 'reject-if-not-empty' }));
                return;
              }
              if (mode === 'move-to-chapter') {
                report(
                  runtime.deleteChapter(chapterId, {
                    kind: 'move-to-chapter',
                    chapterId: targetChapterId,
                  }),
                );
                return;
              }
              report(runtime.deleteChapter(chapterId, { kind: 'delete-blocks' }));
            }}
          >
            Delete
          </Button>
        </>
      }
    >
      <p className="nf-dialog-text">“{title}”</p>
      {blockCount > 0 ? (
        <fieldset className="nf-fieldset">
          <legend className="nf-legend">
            {blockCount === 1
              ? 'What about its 1 top-level block?'
              : `What about its ${blockCount} top-level blocks?`}
          </legend>
          <label className="nf-radio">
            <input
              type="radio"
              name="delete-chapter-mode"
              checked={mode === 'move-to-chapter'}
              onChange={() => setMode('move-to-chapter')}
            />
            <span>Move blocks to another chapter</span>
          </label>
          {mode === 'move-to-chapter' && otherChapters.length > 0 ? (
            <label className="nf-field">
              <span className="nf-field-label">Destination chapter</span>
              <select
                className="nf-input"
                aria-label="Destination chapter"
                value={targetChapterId}
                onChange={(event) => setTargetChapterId(event.target.value)}
              >
                {otherChapters.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.title?.trim() || 'Untitled chapter'}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="nf-radio">
            <input
              type="radio"
              name="delete-chapter-mode"
              checked={mode === 'delete-blocks'}
              onChange={() => setMode('delete-blocks')}
            />
            <span>Delete chapter and all its blocks</span>
          </label>
        </fieldset>
      ) : null}
    </Frame>
  );
}

