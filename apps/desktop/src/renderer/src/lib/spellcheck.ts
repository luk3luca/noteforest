/**
 * Personal spellcheck preference for block editors (`ActiveBlockEditor` and
 * `PageBlockEditor`). Stored in localStorage, defaulting to `false` so
 * technical/STEM notes keep clean prose unless the user opts in.
 */

import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'noteforest.spellcheck';
const listeners = new Set<() => void>();

export function getSpellcheckEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setSpellcheckEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors in restricted environments.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSpellcheck(): boolean {
  return useSyncExternalStore(subscribe, getSpellcheckEnabled, () => false);
}
