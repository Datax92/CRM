'use client';

/**
 * The WhatsApp monitor (owner, 2026-12-02: "admin should be able to access all
 * the WhatsApp messages of employees or numbers added"). Admin only, read-only.
 *
 * Every chat on every connected number, newest first, live. A chat whose
 * customer is already a lead says so — the lead's status and holder are on the
 * row's pill and in the contact panel, with a link into the lead — because the
 * point of watching these chats inside a CRM is to see them beside the
 * pipeline. Matched by `phoneKey`, the same normalisation the Data Bank and
 * the duplicate checks use, against the admin's lead window (already loaded
 * and synced, so the match costs no reads).
 *
 * New customer messages raise a popup and a ping (switchable), and the tab
 * title carries the number of chats awaiting a reply.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Bell, BellOff, MessageCircle, Search, Smartphone, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useLeads, type Lead } from '@/hooks/useLeads';
import { CHAT_PAGE, useWaConversations, useWaNumbers, type WaConversation, type WaNumber } from '@/hooks/useWhatsAppMonitor';
import { phoneKey } from '@/lib/dataBank';
import { formatWaPhone, isAwaiting, previewText } from '@/lib/whatsappMonitor';
import { IS_DEMO } from '@/lib/demo/store';
import { W, isTodayMs, listTime, playPing } from './waChrome';
import { Avatar, ChatPane, LeadPill, displayName } from './WaChatPane';
import { WaNumbersModal } from './WaNumbersModal';

type Filter = 'all' | 'awaiting' | 'today' | 'leads' | 'unknown';
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'awaiting', label: 'Awaiting reply' },
  { id: 'today', label: 'Today' },
  { id: 'leads', label: 'Leads' },
  { id: 'unknown', label: 'Not a lead' },
];

// ---- The sound switch, kept per browser --------------------------------------
const SOUND_KEY = 'wa-monitor-sound';
const soundListeners = new Set<() => void>();
const readSound = () => {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
};
function setSound(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {
    // Storage blocked: the switch just will not be remembered.
  }
  soundListeners.forEach((l) => l());
}
const subscribeSound = (l: () => void) => {
  soundListeners.add(l);
  return () => soundListeners.delete(l);
};

// ---- The once-an-hour retry of files that failed to copy -----------------------
const SWEEP_KEY = 'wa-archive-sweep';
const SWEEP_EVERY = 60 * 60_000;

interface Toast {
  key: string;
  chat: WaConversation;
  name: string;
  handler: string;
}

export function WhatsAppMonitor() {
  const { user, role, getIdToken } = useAuth();
  const isAdmin = role === 'admin';
  const isMobile = useIsMobile();
  const sound = useSyncExternalStore(subscribeSound, readSound, () => true);

  const { numbers } = useWaNumbers(isAdmin);
  const [numberFilter, setNumberFilter] = useState<string | null>(null);
  const [size, setSize] = useState(CHAT_PAGE);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<WaConversation | null>(null);
  const [showNumbers, setShowNumbers] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const labelOf = useCallback(
    (phoneNumberId: string | null, businessNumber?: string | null) => {
      const n = numbers.find((x) => x.id === phoneNumberId);
      return n?.label || n?.verifiedName || formatWaPhone(n?.displayNumber?.replace(/\s/g, '') || businessNumber);
    },
    [numbers]
  );

  const { leads } = useLeads(isAdmin ? 'admin' : null, user?.uid);
  const leadByKey = useMemo(() => {
    const map = new Map<string, Lead>();
    for (const l of leads) {
      const k = phoneKey(l.phone);
      // The newest lead on a number wins; `leads` is newest first.
      if (k && !map.has(k)) map.set(k, l);
    }
    return map;
  }, [leads]);
  const leadOf = useCallback((c: WaConversation) => leadByKey.get(c.customerKey || phoneKey(c.customer)) ?? null, [leadByKey]);

  const dismiss = useCallback((key: string) => setToasts((t) => t.filter((x) => x.key !== key)), []);

  const onArrive = useCallback(
    (c: WaConversation) => {
      if (selected?.id === c.id && document.visibilityState === 'visible') return;
      if (readSound()) playPing();
      const key = `${c.id}-${c.lastAt}`;
      const toast: Toast = { key, chat: c, name: displayName(c, leadOf(c)), handler: labelOf(c.phoneNumberId, c.businessNumber) };
      setToasts((t) => [...t.filter((x) => x.chat.id !== c.id), toast].slice(-4));
      setTimeout(() => dismiss(key), 7000);
    },
    [selected, leadOf, labelOf, dismiss]
  );

  const { conversations, loading, error, full } = useWaConversations(isAdmin, numberFilter, size, onArrive);

  // The chat being read stays current even when it drops out of the loaded page.
  const open = selected ? (conversations.find((c) => c.id === selected.id) ?? selected) : null;

  const awaitingCount = useMemo(() => conversations.filter(isAwaiting).length, [conversations]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    return conversations.filter((c) => {
      const lead = leadOf(c);
      if (filter === 'awaiting' && !isAwaiting(c)) return false;
      if (filter === 'today' && !isTodayMs(c.lastAt)) return false;
      if (filter === 'leads' && !lead) return false;
      if (filter === 'unknown' && lead) return false;
      if (!q) return true;
      return (
        (digits.length >= 3 && c.customer.includes(digits)) ||
        displayName(c, lead).toLowerCase().includes(q) ||
        c.lastMessage.toLowerCase().includes(q) ||
        labelOf(c.phoneNumberId, c.businessNumber).toLowerCase().includes(q)
      );
    });
  }, [conversations, filter, search, leadOf, labelOf]);

  const chatCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of conversations) if (c.phoneNumberId) m.set(c.phoneNumberId, (m.get(c.phoneNumberId) ?? 0) + 1);
    return m;
  }, [conversations]);

  // Awaiting chats in the tab title, as WhatsApp Web does.
  useEffect(() => {
    const original = document.title;
    return () => {
      document.title = original;
    };
  }, []);
  useEffect(() => {
    document.title = `${awaitingCount ? `(${awaitingCount}) ` : ''}WhatsApp Monitor`;
  }, [awaitingCount]);

  // Retry files whose copy failed, at most once an hour per browser.
  useEffect(() => {
    if (!isAdmin || IS_DEMO) return;
    try {
      if (Date.now() - Number(localStorage.getItem(SWEEP_KEY) || 0) < SWEEP_EVERY) return;
      localStorage.setItem(SWEEP_KEY, String(Date.now()));
    } catch {
      // Storage blocked: run it anyway; the server bounds the work.
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sweep = async () => {
      try {
        const res = await fetch('/api/whatsapp/archive', { method: 'POST', headers: { authorization: `Bearer ${await getIdToken()}` } });
        const data = (await res.json().catch(() => null)) as { more?: boolean } | null;
        if (data?.more && !stopped) timer = setTimeout(sweep, 5.5 * 60_000);
      } catch {
        // Offline; the next open tries again.
      }
    };
    sweep();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [isAdmin, getIdToken]);

  const pickNumber = (id: string | null) => {
    setNumberFilter(id);
    setSize(CHAT_PAGE);
    if (id && open && open.phoneNumberId !== id) setSelected(null);
  };

  if (role && !isAdmin) {
    return <p style={{ padding: 24, color: W.muted }}>Only the administrator can read WhatsApp chats.</p>;
  }

  const list = (
    <section
      aria-label="Chats"
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        width: isMobile ? '100%' : 380,
        flex: isMobile ? 1 : undefined,
        flexShrink: 0,
        background: W.surface,
        borderRight: isMobile ? 'none' : `1px solid ${W.border}`,
      }}
    >
      <div style={{ background: W.gradient, color: '#fff', padding: isMobile ? 'calc(env(safe-area-inset-top, 0px) + 14px) 14px 14px' : '16px 18px', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <MessageCircle size={22} />
          <h1 style={{ fontFamily: W.font, fontSize: 19, fontWeight: 800, color: '#fff', margin: 0, flex: 1 }}>WhatsApp Monitor</h1>
          <button type="button" onClick={() => setSound(!sound)} aria-label={sound ? 'Turn the alert sound off' : 'Turn the alert sound on'} title={sound ? 'Sound on' : 'Sound off'} style={headerButton}>
            {sound ? <Bell size={18} /> : <BellOff size={18} />}
          </button>
          <button type="button" onClick={() => setShowNumbers(true)} aria-label="Numbers" title="Numbers" style={headerButton}>
            <Smartphone size={18} />
          </button>
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--brand-wash)', marginTop: 6 }}>
          {numbers.length} {numbers.length === 1 ? 'number' : 'numbers'} · {conversations.length}
          {full ? '+' : ''} chats · {awaitingCount} awaiting a reply
        </div>
      </div>

      <div style={{ padding: '10px 12px 6px', display: 'flex', flexDirection: 'column', gap: 8, borderBottom: `1px solid ${W.softBorder}`, flexShrink: 0 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, background: W.field, border: `1px solid ${W.border}`, borderRadius: 10, padding: '0 10px' }}>
          <Search size={16} color={W.faint} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, number or message"
            aria-label="Search chats"
            style={{ flex: 1, border: 'none', outline: 'none', background: 'transparent', fontSize: 16, padding: '9px 0', color: W.ink, minWidth: 0 }}
          />
        </label>
        {numbers.length > 1 ? (
          <select
            value={numberFilter ?? ''}
            onChange={(e) => pickNumber(e.target.value || null)}
            aria-label="Whose chats"
            style={{ fontSize: 16, padding: '8px 10px', borderRadius: 10, border: `1px solid ${W.border}`, background: W.surface, color: W.ink }}
          >
            <option value="">Every number</option>
            {numbers.map((n: WaNumber) => (
              <option key={n.id} value={n.id}>
                {labelOf(n.id)}
              </option>
            ))}
          </select>
        ) : null}
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 4 }}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              aria-pressed={filter === f.id}
              style={{
                flexShrink: 0,
                fontSize: 12.5,
                fontWeight: 700,
                borderRadius: 999,
                padding: '5px 11px',
                cursor: 'pointer',
                border: `1px solid ${filter === f.id ? W.tealInk : W.border}`,
                background: filter === f.id ? W.tealInk : W.surface,
                color: filter === f.id ? '#fff' : W.body,
              }}
            >
              {f.label}
              {f.id === 'awaiting' && awaitingCount ? ` ${awaitingCount}` : ''}
            </button>
          ))}
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
        {error ? (
          <p style={{ padding: 18, color: W.redInk, fontSize: 13.5 }}>{error}</p>
        ) : loading ? (
          <p style={{ padding: 18, color: W.muted, fontSize: 13.5 }}>Loading chats…</p>
        ) : numbers.length === 0 && conversations.length === 0 ? (
          <div style={{ padding: 22, color: W.muted, fontSize: 13.5, lineHeight: 1.55 }}>
            No number is connected yet.{' '}
            <button type="button" onClick={() => setShowNumbers(true)} style={{ border: 'none', background: 'none', padding: 0, color: W.tealInk, fontWeight: 700, cursor: 'pointer', fontSize: 13.5 }}>
              Connect one
            </button>{' '}
            and its chats will appear here as they happen.
          </div>
        ) : visible.length === 0 ? (
          <p style={{ padding: 18, color: W.muted, fontSize: 13.5 }}>{search || filter !== 'all' ? 'No chat matches.' : 'No chats recorded yet.'}</p>
        ) : (
          visible.map((c) => {
            const lead = leadOf(c);
            const name = displayName(c, lead);
            const active = open?.id === c.id;
            const waiting = isAwaiting(c);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelected(c)}
                aria-current={active ? 'true' : undefined}
                style={{
                  display: 'flex',
                  gap: 12,
                  width: '100%',
                  textAlign: 'left',
                  padding: '11px 14px',
                  border: 'none',
                  borderBottom: `1px solid ${W.rowBorder}`,
                  background: active ? W.selected : waiting ? W.unopened : W.surface,
                  cursor: 'pointer',
                }}
              >
                <Avatar name={name} seed={c.customer} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                    <span style={{ flex: 1, minWidth: 0, fontWeight: waiting ? 800 : 700, color: W.ink, fontSize: 14.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
                    <span style={{ fontSize: 11.5, color: waiting ? W.tealInk : W.faint, fontWeight: waiting ? 700 : 500, flexShrink: 0 }}>{listTime(c.lastAt)}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: W.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {c.lastDirection === 'out' ? 'Reply: ' : ''}
                      {previewText(c.lastMessage)}
                    </span>
                    {waiting ? (
                      <span aria-label={`${c.unread} unanswered`} style={{ minWidth: 20, height: 20, borderRadius: 10, background: W.badge, color: '#fff', fontSize: 11, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 6px', flexShrink: 0 }}>
                        {c.unread}
                      </span>
                    ) : null}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, color: W.label, fontWeight: 700 }}>{labelOf(c.phoneNumberId, c.businessNumber)}</span>
                    {lead ? <LeadPill lead={lead} /> : null}
                  </div>
                </div>
              </button>
            );
          })
        )}
        {full && !search && filter === 'all' ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 14 }}>
            <button
              type="button"
              onClick={() => setSize((n) => n + CHAT_PAGE)}
              style={{ fontSize: 13, fontWeight: 700, color: W.tealInk, background: W.surface, border: `1px solid ${W.border}`, borderRadius: 999, padding: '7px 16px', cursor: 'pointer' }}
            >
              Load older chats
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );

  const chat = open ? (
    <ChatPane
      key={open.id}
      conversation={open}
      numberLabel={labelOf(open.phoneNumberId, open.businessNumber)}
      lead={leadOf(open)}
      isMobile={isMobile}
      onBack={() => setSelected(null)}
    />
  ) : (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: W.chatGround, padding: 32, textAlign: 'center' }}>
      <div style={{ width: 88, height: 88, borderRadius: '50%', background: W.tealTint, display: 'flex', alignItems: 'center', justifyContent: 'center', color: W.tealInk }}>
        <MessageCircle size={40} />
      </div>
      <h2 style={{ fontFamily: W.font, fontSize: 22, fontWeight: 800, color: W.ink, margin: '18px 0 6px' }}>Your team&apos;s WhatsApp, in one place</h2>
      <p style={{ maxWidth: 420, fontSize: 14, color: W.muted, lineHeight: 1.6, margin: 0 }}>
        Every chat on every connected number, as it happens. Pick a chat to read it. Messages the customer or the employee deletes or edits are kept.
      </p>
    </div>
  );

  return (
    <div
      className={isMobile ? undefined : '-m-6 md:-m-8'}
      style={{
        display: 'flex',
        fontFamily: W.font,
        background: W.page,
        overflow: 'hidden',
        ...(isMobile ? { flex: 1, minHeight: 0, position: 'relative' } : { height: 'calc(100dvh - 4.5rem)', minHeight: 520 }),
      }}
    >
      {isMobile ? (open ? chat : list) : (
        <>
          {list}
          {chat}
        </>
      )}

      {showNumbers ? <WaNumbersModal numbers={numbers} chatCounts={chatCounts} onClose={() => setShowNumbers(false)} /> : null}

      <Toasts
        toasts={toasts}
        isMobile={isMobile}
        onDismiss={dismiss}
        onOpen={(t) => {
          setSelected(t.chat);
          dismiss(t.key);
        }}
      />
    </div>
  );
}

const headerButton: React.CSSProperties = {
  width: 34,
  height: 34,
  borderRadius: 10,
  border: '1px solid rgba(255,255,255,0.25)',
  background: 'rgba(255,255,255,0.12)',
  color: '#fff',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

function Toasts({ toasts, isMobile, onDismiss, onOpen }: { toasts: Toast[]; isMobile: boolean; onDismiss: (key: string) => void; onOpen: (t: Toast) => void }) {
  if (toasts.length === 0 || typeof document === 'undefined') return null;
  // Portalled: every page sits inside `.animate-page-transition`, whose
  // `will-change: transform` would pin a fixed element to the page instead.
  return createPortal(
    <div
      aria-live="polite"
      style={{
        position: 'fixed',
        zIndex: 150,
        right: isMobile ? 12 : 24,
        left: isMobile ? 12 : undefined,
        top: isMobile ? 'calc(env(safe-area-inset-top, 0px) + 12px)' : undefined,
        bottom: isMobile ? undefined : 24,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        width: isMobile ? undefined : 340,
      }}
    >
      {toasts.map((t) => (
        <div key={t.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: W.surface, border: `1px solid ${W.border}`, borderLeft: `4px solid ${W.tealInk}`, borderRadius: 12, padding: 12, boxShadow: '0 10px 30px rgba(15,42,40,0.18)', fontFamily: W.font }}>
          <button type="button" onClick={() => onOpen(t)} style={{ flex: 1, minWidth: 0, textAlign: 'left', border: 'none', background: 'none', padding: 0, cursor: 'pointer' }}>
            <div style={{ fontSize: 13.5, fontWeight: 800, color: W.ink }}>
              {t.name} <span style={{ fontWeight: 600, color: W.muted }}>→ {t.handler}</span>
            </div>
            <div style={{ fontSize: 13, color: W.body, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{previewText(t.chat.lastMessage)}</div>
          </button>
          <button type="button" onClick={() => onDismiss(t.key)} aria-label="Dismiss" style={{ border: 'none', background: 'none', color: W.faint, cursor: 'pointer', padding: 0 }}>
            <X size={16} />
          </button>
        </div>
      ))}
    </div>,
    document.body
  );
}
