'use client';

/**
 * Live reads for the WhatsApp monitor (admin only — the rules refuse anybody
 * else, so these hooks are only enabled for the admin).
 *
 * Read cost, which matters on this project's free plan:
 * - the chat list watches the newest `CHAT_PAGE` chats (more on request);
 * - an open chat watches only its newest `MESSAGE_PAGE` messages; older pages
 *   are fetched once each with a cursor while the admin scrolls up, and are
 *   kept, so scrolling back down never re-reads them.
 * Paging uses the sort keys the webhook writes (`lib/whatsappMonitor`): a
 * range on one field is served by Firestore's automatic index, so nothing has
 * to be deployed for these queries.
 */

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { collection, limit, orderBy, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { getDocs, onSnapshot } from '@/lib/firebase/meteredFirestore';
import { timestampMillis } from '@/lib/dates';
import { isAwaiting, sortKeyRange } from '@/lib/whatsappMonitor';
import { IS_DEMO } from '@/lib/demo/store';
import { DEMO_WA_CONVERSATIONS, DEMO_WA_MESSAGES, DEMO_WA_NUMBERS } from '@/lib/demo/whatsappFixture';

export const CHAT_PAGE = 100;
export const MESSAGE_PAGE = 60;

export interface WaNumber {
  id: string;
  displayNumber: string | null;
  verifiedName: string | null;
  label: string | null;
  wabaId: string | null;
  historySync: string | null;
  connectedAt: number | null;
}

export interface WaConversation {
  id: string;
  phoneNumberId: string | null;
  businessNumber: string | null;
  customer: string;
  customerKey: string;
  customerName: string | null;
  lastMessage: string;
  lastDirection: 'in' | 'out' | null;
  lastAt: number | null;
  unread: number;
}

export interface WaMessage {
  id: string;
  conversationId: string;
  direction: 'in' | 'out';
  source: string;
  type: string;
  text: string;
  editedText: string | null;
  revoked: boolean;
  viewOnce: boolean;
  media: { id: string; mimeType: string | null; filename: string | null } | null;
  saved: boolean;
  mediaError: string | null;
  status: string | null;
  timestamp: number;
  sortKey: string;
  originalId: string | null;
  phoneNumberId: string | null;
  unsupportedType: string | null;
  /** Meta's reason, when it could not copy the message. */
  errorText: string | null;
}

type Raw = Record<string, unknown>;
const s = (v: unknown) => (v == null ? '' : String(v));

export function readNumber(id: string, d: Raw): WaNumber {
  return {
    id,
    displayNumber: d.displayNumber ? s(d.displayNumber) : null,
    verifiedName: d.verifiedName ? s(d.verifiedName) : null,
    label: d.label ? s(d.label) : null,
    wabaId: d.wabaId ? s(d.wabaId) : null,
    historySync: d.historySync ? s(d.historySync) : null,
    connectedAt: timestampMillis(d.connectedAt),
  };
}

/* Every field the screen shows is read here — this project's most-repeated bug
   is a field typed on the interface and never taken out of the snapshot. */
export function readConversation(id: string, d: Raw): WaConversation {
  return {
    id,
    phoneNumberId: d.phoneNumberId ? s(d.phoneNumberId) : null,
    businessNumber: d.businessNumber ? s(d.businessNumber) : null,
    customer: s(d.customer),
    customerKey: s(d.customerKey),
    customerName: d.customerName ? s(d.customerName) : null,
    lastMessage: s(d.lastMessage),
    lastDirection: d.lastDirection === 'in' || d.lastDirection === 'out' ? d.lastDirection : null,
    lastAt: timestampMillis(d.lastAt),
    unread: Number(d.unread) || 0,
  };
}

export function readMessage(id: string, d: Raw): WaMessage {
  const media = d.media && typeof d.media === 'object' ? (d.media as Raw) : null;
  return {
    id,
    conversationId: s(d.conversationId),
    direction: d.direction === 'out' ? 'out' : 'in',
    source: s(d.source),
    type: s(d.type) || 'text',
    text: s(d.text),
    editedText: d.editedText != null ? s(d.editedText) : null,
    revoked: d.revoked === true,
    viewOnce: d.viewOnce === true,
    media: media?.id ? { id: s(media.id), mimeType: media.mimeType ? s(media.mimeType) : null, filename: media.filename ? s(media.filename) : null } : null,
    saved: Boolean(d.archive),
    mediaError: d.archiveError ? s(d.archiveError) : null,
    status: d.status ? s(d.status) : null,
    timestamp: timestampMillis(d.timestamp) ?? 0,
    sortKey: s(d.sortKey) || id,
    originalId: d.originalId ? s(d.originalId) : null,
    phoneNumberId: d.phoneNumberId ? s(d.phoneNumberId) : null,
    unsupportedType: d.unsupportedType ? s(d.unsupportedType) : null,
    errorText: readError(d.errors),
  };
}

interface Keyed<T> {
  key: string;
  rows: T[];
  error: string | null;
}

const describe = (err: unknown) =>
  (err as { code?: string })?.code === 'permission-denied'
    ? 'Only the administrator can read WhatsApp chats.'
    : (err as Error)?.message || 'Could not load WhatsApp chats.';

export function useWaNumbers(enabled: boolean) {
  const [state, setState] = useState<Keyed<WaNumber>>({ key: '', rows: [], error: null });
  const live = enabled && !IS_DEMO;
  useEffect(() => {
    if (!live) return;
    return onSnapshot(
      collection(db, 'waNumbers'),
      (snap) => setState({ key: 'numbers', rows: snap.docs.map((d) => readNumber(d.id, d.data())), error: null }),
      (err) => setState({ key: 'numbers', rows: [], error: describe(err) })
    );
  }, [live]);
  if (IS_DEMO) return { numbers: DEMO_WA_NUMBERS, loading: false, error: null };
  return { numbers: state.rows, loading: live && state.key !== 'numbers', error: state.error };
}

/** The newest chats, all numbers or one. */
/** Only messages this recent raise an alert, so a history import stays quiet. */
const ALERT_WINDOW_MS = 3 * 60_000;

export function useWaConversations(
  enabled: boolean,
  phoneNumberId: string | null,
  size: number,
  /** A customer has just written and nobody has answered yet. */
  onArrive?: (chat: WaConversation) => void
) {
  const key = `${phoneNumberId ?? 'all'}:${size}`;
  const [state, setState] = useState<Keyed<WaConversation>>({ key: '', rows: [], error: null });
  const live = enabled && !IS_DEMO;
  const arrive = useEffectEvent((chat: WaConversation) => onArrive?.(chat));
  useEffect(() => {
    if (!live) return;
    const chats = collection(db, 'waConversations');
    let q;
    if (phoneNumberId) {
      const [from, to] = sortKeyRange(phoneNumberId);
      q = query(chats, where('numberSortKey', '>=', from), where('numberSortKey', '<=', to), orderBy('numberSortKey', 'desc'), limit(size));
    } else {
      q = query(chats, orderBy('lastAt', 'desc'), limit(size));
    }
    let first = true;
    return onSnapshot(
      q,
      (snap) => {
        if (!first) {
          for (const change of snap.docChanges()) {
            if (change.type === 'removed') continue;
            const c = readConversation(change.doc.id, change.doc.data());
            if (isAwaiting(c) && c.lastAt && Date.now() - c.lastAt < ALERT_WINDOW_MS) arrive(c);
          }
        }
        first = false;
        setState({ key, rows: snap.docs.map((d) => readConversation(d.id, d.data())), error: null });
      },
      (err) => setState({ key, rows: [], error: describe(err) })
    );
  }, [live, phoneNumberId, size, key]);

  if (IS_DEMO) {
    const rows = DEMO_WA_CONVERSATIONS.filter((c) => !phoneNumberId || c.phoneNumberId === phoneNumberId);
    return { conversations: rows, loading: false, error: null, full: false };
  }
  // While a bigger page loads, keep showing the smaller one rather than a spinner.
  const ready = state.key === key;
  return {
    conversations: state.rows,
    loading: live && !ready && state.rows.length === 0,
    error: state.error,
    full: ready && state.rows.length >= size,
  };
}

/** One chat's messages, oldest first: the newest page live, older pages kept. */
export function useWaThread(conversationId: string | null) {
  const [newest, setNewest] = useState<{ id: string | null; rows: WaMessage[] }>({ id: null, rows: [] });
  const [kept, setKept] = useState<{ id: string | null; rows: Map<string, WaMessage>; done: boolean }>({
    id: null,
    rows: new Map(),
    done: false,
  });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    if (!conversationId || IS_DEMO) return;
    const [from, to] = sortKeyRange(conversationId);
    const q = query(
      collection(db, 'waMessages'),
      where('sortKey', '>=', from),
      where('sortKey', '<=', to),
      orderBy('sortKey', 'desc'),
      limit(MESSAGE_PAGE)
    );
    return onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs.map((d) => readMessage(d.id, d.data()));
        // A new message pushes the oldest out of the watched page; it stays on screen.
        const dropped = snap
          .docChanges()
          .filter((c) => c.type === 'removed')
          .map((c) => readMessage(c.doc.id, c.doc.data()));
        if (dropped.length) {
          setKept((k) => {
            const base = k.id === conversationId ? k : { id: conversationId, rows: new Map<string, WaMessage>(), done: false };
            const next = new Map(base.rows);
            for (const m of dropped) next.set(m.id, m);
            return { ...base, rows: next };
          });
        }
        setNewest({ id: conversationId, rows });
      },
      () => setNewest({ id: conversationId, rows: [] })
    );
  }, [conversationId]);

  const thread = useMemo(() => {
    if (!conversationId) return null;
    if (IS_DEMO) return DEMO_WA_MESSAGES.filter((m) => m.conversationId === conversationId).sort(byTime);
    if (newest.id !== conversationId) return null;
    const all = new Map(kept.id === conversationId ? kept.rows : []);
    for (const m of newest.rows) all.set(m.id, m);
    return [...all.values()].sort(byTime);
  }, [conversationId, newest, kept]);

  const done = kept.id === conversationId && kept.done;
  const hasOlder = !IS_DEMO && Boolean(thread && !done && thread.length >= MESSAGE_PAGE);

  const loadOlder = useCallback(async () => {
    const oldest = thread?.[0]?.sortKey;
    if (!conversationId || !oldest || busy.current) return;
    busy.current = true;
    setLoadingOlder(true);
    try {
      const [from] = sortKeyRange(conversationId);
      const snap = await getDocs(
        query(
          collection(db, 'waMessages'),
          where('sortKey', '>=', from),
          where('sortKey', '<', oldest),
          orderBy('sortKey', 'desc'),
          limit(MESSAGE_PAGE)
        )
      );
      const rows = snap.docs.map((d) => readMessage(d.id, d.data()));
      setKept((k) => {
        const base = k.id === conversationId ? k : { id: conversationId, rows: new Map<string, WaMessage>(), done: false };
        const next = new Map(base.rows);
        for (const m of rows) next.set(m.id, m);
        return { id: conversationId, rows: next, done: base.done || snap.size < MESSAGE_PAGE };
      });
    } catch (err) {
      console.error('[whatsapp] older messages', err);
    } finally {
      busy.current = false;
      setLoadingOlder(false);
    }
  }, [conversationId, thread]);

  /* Edits and deletes are applied to the message they point at; their own
     record is hidden unless that message was never stored (then it stays as a
     note — once nothing older is left to load). */
  const messages = useMemo(() => {
    if (!thread) return null;
    const ids = new Set(thread.map((m) => m.id));
    return thread.filter(
      (m) => !(m.originalId && (m.type === 'edit' || m.type === 'revoke') && (hasOlder || ids.has(m.originalId)))
    );
  }, [thread, hasOlder]);

  return { messages, loading: Boolean(conversationId) && !thread, hasOlder, loadingOlder, loadOlder };
}

export function byTime(a: WaMessage, b: WaMessage): number {
  return a.timestamp - b.timestamp || (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0);
}

function readError(v: unknown): string | null {
  const e = Array.isArray(v) ? (v[0] as { details?: unknown; title?: unknown } | undefined) : undefined;
  const t = e ? String(e.details || e.title || '') : '';
  return t || null;
}
