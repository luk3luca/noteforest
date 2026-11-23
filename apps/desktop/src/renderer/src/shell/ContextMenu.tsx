import { Menu, MenuItem, Separator } from 'react-aria-components';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight } from 'lucide-react';
import { createPortal } from 'react-dom';
import { type MenuEntry, useShell } from '../state/shell';

function MenuItems({
  items,
  hasChecks,
  openSubmenuId,
  onHoverEntry,
  onOpenSubmenu,
}: {
  items: MenuEntry[];
  hasChecks: boolean;
  openSubmenuId: string | null;
  onHoverEntry: (entry: MenuEntry, element: HTMLElement) => void;
  onOpenSubmenu: (entry: MenuEntry, element: HTMLElement) => void;
}): JSX.Element {
  return (
    <>
      {items.map((entry) =>
        entry.separator === true ? (
          <Separator key={entry.id} className="nf-menu-separator" data-menu-separator={entry.id} />
        ) : (
          <MenuItem
            key={entry.id}
            id={entry.id}
            data-menu-entry={entry.id}
            data-menu-checked={entry.checked === true ? 'true' : undefined}
            data-menu-submenu={entry.children !== undefined ? 'true' : undefined}
            aria-haspopup={entry.children !== undefined ? 'menu' : undefined}
            aria-expanded={entry.children !== undefined ? openSubmenuId === entry.id : undefined}
            textValue={entry.label}
            isDisabled={entry.disabled === true}
            onHoverStart={(event) => {
              if (event.target instanceof HTMLElement) onHoverEntry(entry, event.target);
            }}
            className={({ isFocused, isDisabled }) =>
              [
                'nf-menu-item',
                isFocused || openSubmenuId === entry.id ? 'nf-menu-item-focused' : '',
                isDisabled ? 'nf-menu-item-disabled' : '',
                entry.danger === true ? 'nf-menu-item-danger' : '',
              ]
                .filter((part) => part.length > 0)
                .join(' ')
            }
          >
            {hasChecks ? (
              <span className="nf-menu-check" aria-hidden="true">
                {entry.checked === true ? <Check size={12} strokeWidth={1.8} /> : null}
              </span>
            ) : null}
            <span className="nf-menu-copy">
              <span className="nf-menu-label">{entry.label}</span>
              {entry.description === undefined ? null : (
                <span className="nf-menu-description">{entry.description}</span>
              )}
            </span>
            {entry.children !== undefined ? (
              <ChevronRight size={12} strokeWidth={1.6} className="nf-menu-submenu-chevron" aria-hidden="true" />
            ) : entry.shortcut === undefined ? null : (
              <kbd className="nf-menu-shortcut">{entry.shortcut}</kbd>
            )}
          </MenuItem>
        ),
      )}
    </>
  );
}

export function ContextMenu(): JSX.Element | null {
  const menu = useShell((state) => state.contextMenu);
  const close = useShell((state) => state.closeContextMenu);
  const ref = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const openRef = useRef(false);
  const actionTakenRef = useRef(false);
  const [submenu, setSubmenu] = useState<{ entry: MenuEntry; top: number; left: number } | null>(null);

  useEffect(() => {
    setSubmenu(null);
  }, [menu]);

  // Capture before descendants mount and move focus into the menu. A passive
  // effect runs after the menu's own auto-focus and would record the first
  // item instead of the control that opened the menu.
  if (menu !== null && !openRef.current) {
    actionTakenRef.current = false;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  openRef.current = menu !== null;

  useEffect(() => {
    if (menu === null) return undefined;
    const previousFocus = previousFocusRef.current;
    const focusableItems = (): HTMLElement[] => [
      ...(ref.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([aria-disabled="true"])',
      ) ?? []),
    ];
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusableItems();
      if (items.length === 0) return;
      // Trap Tab in both directions, including when focus starts outside the
      // menu (for example after a click on a non-focusable row).
      event.preventDefault();
      event.stopPropagation();
      const active = document.activeElement;
      const current = active instanceof HTMLElement ? items.indexOf(active) : -1;
      const next =
        current < 0
          ? event.shiftKey
            ? items.length - 1
            : 0
          : (current + (event.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    };
    window.addEventListener('keydown', onKeyDown, true);
    // React Aria renders the collection through a portal in a later commit, so
    // wait until every action exists before focusing the first one. Focusing a
    // partially rendered menu could land on an arbitrary item.
    const expected = menu.items.filter(
      (entry) => entry.separator !== true && entry.disabled !== true,
    ).length;
    let frame = 0;
    let attempts = 0;
    const focusFirst = (): void => {
      const items = focusableItems();
      if (expected === 0) return;
      if (items.length >= expected && items[0] !== undefined) {
        items[0].focus();
        return;
      }
      attempts += 1;
      if (attempts < 20) frame = requestAnimationFrame(focusFirst);
    };
    focusFirst();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown, true);
      // An action owns the next focus target (a new/surviving block, a dialog,
      // or a palette). Restoring the pre-menu control after an async command
      // would steal the caret back to the block the action just replaced.
      if (actionTakenRef.current) return;
      if (previousFocus === null || !previousFocus.isConnected) return;
      // Restore only when the close did not hand focus to a dialog or palette;
      // those surfaces own their own initial focus.
      requestAnimationFrame(() => {
        const state = useShell.getState();
        if (state.contextMenu !== null || state.dialog !== null || state.paletteOpen) return;
        const active = document.activeElement;
        const insideMenu =
          active instanceof HTMLElement && active.closest('.nf-menu') !== null;
        const onBody = active === null || active === document.body;
        // A menu action may deliberately focus a block or another surface.
        // Only bring focus back when the menu still owns it (or it fell to the
        // page body when the focused item unmounted).
        if (!insideMenu && !onBody) return;
        previousFocus.focus();
      });
    };
  }, [menu, close]);

  if (menu === null) return null;
  const width = 224;
  const maxHeight = Math.max(160, window.innerHeight - 16);
  const estimateHeight = (items: MenuEntry[]): number =>
    Math.min(
      items.reduce((sum, item) => sum + (item.description === undefined ? 28 : 42), 12),
      maxHeight,
    );
  const height = estimateHeight(menu.items);
  const hasChecks = menu.items.some((item) => item.checked !== undefined);
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - width - 8));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - height - 8));

  const openSubmenuFor = (entry: MenuEntry, element: HTMLElement): void => {
    if (entry.children === undefined || entry.children.length === 0) {
      setSubmenu(null);
      return;
    }
    const itemRect = element.getBoundingClientRect();
    const menuRect = ref.current?.getBoundingClientRect();
    const subHeight = estimateHeight(entry.children);
    const fitsRight = (menuRect?.right ?? left + width) + width + 8 <= window.innerWidth;
    const subLeft = fitsRight
      ? (menuRect?.right ?? left + width) - 4
      : Math.max(8, (menuRect?.left ?? left) - width + 4);
    const subTop = Math.max(8, Math.min(itemRect.top - 4, window.innerHeight - subHeight - 8));
    setSubmenu({ entry, top: subTop, left: subLeft });
  };

  return createPortal(
    <div
      className="nf-menu-overlay"
      data-menu-overlay="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={ref}
        className="nf-menu"
        style={{ left, top, width, maxHeight }}
        role="presentation"
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight') return;
          const active = document.activeElement;
          if (!(active instanceof HTMLElement)) return;
          const id = active.getAttribute('data-menu-entry');
          if (id === null) return;
          const entry = menu.items.find((candidate) => candidate.id === id);
          if (entry?.children === undefined || entry.children.length === 0) return;
          event.preventDefault();
          event.stopPropagation();
          openSubmenuFor(entry, active);
          requestAnimationFrame(() => {
            submenuRef.current
              ?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
              ?.focus();
          });
        }}
      >
        <Menu
          aria-label="Context menu"
          className="nf-menu-list"
          onAction={(key) => {
            const entry = menu.items.find((candidate) => candidate.id === String(key));
            if (entry?.children !== undefined) {
              const itemEl = ref.current?.querySelector<HTMLElement>(
                `[data-menu-entry="${CSS.escape(entry.id)}"]`,
              );
              if (itemEl !== null && itemEl !== undefined) openSubmenuFor(entry, itemEl);
              return;
            }
            actionTakenRef.current = entry !== undefined;
            close();
            entry?.onSelect?.();
          }}
        >
          <MenuItems
            items={menu.items}
            hasChecks={hasChecks}
            openSubmenuId={submenu?.entry.id ?? null}
            onHoverEntry={openSubmenuFor}
            onOpenSubmenu={(entry, element) => {
              openSubmenuFor(entry, element);
              requestAnimationFrame(() => {
                submenuRef.current
                  ?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
                  ?.focus();
              });
            }}
          />
        </Menu>
      </div>
      {submenu !== null && submenu.entry.children !== undefined ? (
        <div
          ref={submenuRef}
          className="nf-menu nf-submenu"
          data-submenu={submenu.entry.id}
          style={{ left: submenu.left, top: submenu.top, width, maxHeight }}
          role="presentation"
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              event.stopPropagation();
              const parentId = submenu.entry.id;
              setSubmenu(null);
              ref.current
                ?.querySelector<HTMLElement>(`[data-menu-entry="${CSS.escape(parentId)}"]`)
                ?.focus();
            }
          }}
        >
          <Menu
            aria-label={submenu.entry.label}
            className="nf-menu-list"
            onAction={(key) => {
              const entry = submenu.entry.children?.find(
                (candidate) => candidate.id === String(key),
              );
              actionTakenRef.current = entry !== undefined;
              close();
              entry?.onSelect?.();
            }}
          >
            <MenuItems
              items={submenu.entry.children}
              hasChecks={submenu.entry.children.some((item) => item.checked !== undefined)}
              openSubmenuId={null}
              onHoverEntry={() => undefined}
              onOpenSubmenu={() => undefined}
            />
          </Menu>
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
