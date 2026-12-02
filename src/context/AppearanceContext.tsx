'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_LOOK, LOOK_KEY, applyLook, parseLook, surpriseLook, type Look } from '@/lib/appearance';
import { useStoredRaw, writeStored } from '@/hooks/useStoredValue';

interface AppearanceValue {
  look: Look;
  /** Change part of the look; the previous look can be brought back with undo. */
  update: (patch: Partial<Look>) => void;
  surprise: () => void;
  undo: () => void;
  canUndo: boolean;
  reset: () => void;
}

const Ctx = createContext<AppearanceValue | null>(null);

/** The look of the app, kept in this browser and applied to the whole page. */
export function AppearanceProvider({ children }: { children: React.ReactNode }) {
  // Read from storage during render. The server (and the hydrating render) cannot see this
  // browser's storage, so it sees the default look; nothing is written until a change is made,
  // so the default can never overwrite a saved look.
  const raw = useStoredRaw(LOOK_KEY);
  const look = useMemo(() => (raw === undefined ? DEFAULT_LOOK : parseLook(raw)), [raw]);
  const history = useRef<Look[]>([]);
  const [canUndo, setCanUndo] = useState(false);

  useEffect(() => {
    if (raw === undefined) return;
    applyLook(look);
  }, [raw, look]);

  // The look a change starts from. Updated after each render so callbacks never read a stale one.
  const current = useRef(look);
  useEffect(() => {
    current.current = look;
  }, [look]);

  const save = (next: Look) => writeStored(LOOK_KEY, JSON.stringify(next));

  const commit = useCallback((next: (prev: Look) => Look) => {
    const prev = current.current;
    history.current = [...history.current, prev].slice(-20);
    setCanUndo(true);
    const value = next(prev);
    current.current = value;
    save(value);
  }, []);

  const update = useCallback(
    (patch: Partial<Look>) =>
      commit((prev) => {
        const next = { ...prev, ...patch };
        // A named theme carries no one-off colours.
        if (patch.theme && patch.theme !== 'unique') {
          delete next.vars;
          delete next.uniqueName;
        }
        return next;
      }),
    [commit]
  );

  const surprise = useCallback(() => commit((prev) => surpriseLook(prev)), [commit]);

  const undo = useCallback(() => {
    const prev = history.current.pop();
    setCanUndo(history.current.length > 0);
    if (prev) {
      current.current = prev;
      save(prev);
    }
  }, []);

  const reset = useCallback(
    () => commit((prev) => ({ ...DEFAULT_LOOK, shortcuts: prev.shortcuts })),
    [commit]
  );

  return <Ctx.Provider value={{ look, update, surprise, undo, canUndo, reset }}>{children}</Ctx.Provider>;
}

export function useAppearance() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAppearance must be used inside AppearanceProvider');
  return v;
}
