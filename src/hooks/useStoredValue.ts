"use client";

/**
 * A value kept in this browser's `localStorage`, read during render.
 *
 * The home screen's layout, its view and the appearance are all per-browser.
 * They used to be read in an effect and copied into state, which this
 * project's lint rule rejects (a `setState` in an effect body) and which drew
 * one frame of the default before the saved value. `useSyncExternalStore`
 * reads storage as the render happens, with a server snapshot of `undefined`
 * — the server cannot see this browser's storage — so hydration still matches.
 *
 * `writeStored` notifies every reader in this tab; the `storage` event covers
 * other tabs.
 */

import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** Save a value and tell every reader. A blocked storage simply does not remember it. */
export function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* not remembered */
  }
  listeners.forEach((l) => l());
}

/**
 * The raw stored string: `undefined` on the server and in the hydrating
 * render, `null` when nothing is stored.
 */
export function useStoredRaw(key: string): string | null | undefined {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    () => undefined
  );
}
