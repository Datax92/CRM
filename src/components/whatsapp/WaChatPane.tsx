'use client';

/**
 * One chat, read-only: the messages, oldest at the top, and the contact panel
 * beside it (or over it, on a phone). Nothing here can send — replies are made
 * by the employee on their own phone, and the screen says so.
 */

import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Ban, Check, CheckCheck, ChevronUp, Download, EyeOff, FileText, Info, Lock, MapPin, Pencil, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useWaThread, type WaConversation, type WaMessage } from '@/hooks/useWhatsAppMonitor';
import type { Lead } from '@/hooks/useLeads';
import { statusLabel } from '@/lib/leadStatus';
import { formatWaPhone, typeLabel } from '@/lib/whatsappMonitor';
import { IS_DEMO } from '@/lib/demo/store';
import { W, avatarColor, clock, dayChip, dayKeyOf, initials } from './waChrome';
import { loadMedia, type MediaAnswer } from './waMedia';

export function displayName(c: WaConversation, lead: Lead | null): string {
  return c.customerName || lead?.name || formatWaPhone(c.customer);
}

export function Avatar({ name, seed, size = 44 }: { name: string; seed: string; size?: number }) {
  return (
    <div
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        flexShrink: 0,
        background: avatarColor(seed),
        color: '#fff',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: size * 0.36,
        fontWeight: 700,
      }}
    >
      {initials(name)}
    </div>
  );
}

export function LeadPill({ lead }: { lead: Lead }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 11,
        fontWeight: 700,
        color: W.tealInk,
        background: W.tealTint,
        borderRadius: 999,
        padding: '2px 8px',
        whiteSpace: 'nowrap',
      }}
    >
      Lead · {statusLabel(lead.status)}
    </span>
  );
}

export function ChatPane({
  conversation,
  numberLabel,
  lead,
  isMobile,
  onBack,
}: {
  conversation: WaConversation;
  numberLabel: string;
  lead: Lead | null;
  isMobile: boolean;
  onBack: () => void;
}) {
  const { messages, loading, hasOlder, loadingOlder, loadOlder } = useWaThread(conversation.id);
  // Closed until the info button is pressed.
  const [infoOpen, setInfoOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const lastCount = useRef(0);
  const firstOldest = useRef<string | null>(null);

  const name = displayName(conversation, lead);

  // Stay at the bottom as messages arrive, unless the admin has scrolled up to
  // read; when older ones are loaded above, keep the reader's place.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !messages) return;
    const oldest = messages[0]?.id ?? null;
    if (lastCount.current === 0) {
      el.scrollTop = el.scrollHeight;
    } else if (oldest !== firstOldest.current && el.dataset.prevHeight) {
      el.scrollTop = el.scrollHeight - Number(el.dataset.prevHeight) + el.scrollTop;
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
    lastCount.current = messages.length;
    firstOldest.current = oldest;
    el.dataset.prevHeight = String(el.scrollHeight);
  }, [messages]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    el.dataset.prevHeight = String(el.scrollHeight);
  };

  // Esc closes the contact panel, then the chat.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName ?? '')) return;
      if (infoOpen && isMobile) setInfoOpen(false);
      else onBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [infoOpen, isMobile, onBack]);

  return (
    <div style={{ display: 'flex', flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }}>
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: isMobile ? '10px 12px' : '12px 18px',
            background: W.surface,
            borderBottom: `1px solid ${W.border}`,
            flexShrink: 0,
          }}
        >
          <button type="button" onClick={onBack} aria-label="Back to chats" style={iconButton}>
            <ArrowLeft size={20} />
          </button>
          <Avatar name={name} seed={conversation.customer} size={40} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span style={{ fontWeight: 700, color: W.ink, fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
              {lead && !isMobile ? <LeadPill lead={lead} /> : null}
            </div>
            <div style={{ fontSize: 12.5, color: W.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {formatWaPhone(conversation.customer)} · with {numberLabel}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setInfoOpen((o) => !o)}
            aria-label="Contact details"
            aria-pressed={infoOpen}
            style={{ ...iconButton, background: infoOpen ? W.tealTint : 'transparent', color: infoOpen ? W.tealInk : W.muted }}
          >
            <Info size={20} />
          </button>
        </div>

        {/* Messages */}
        <div
          ref={scroller}
          onScroll={onScroll}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            background: W.chatGround,
            padding: isMobile ? '12px 10px' : '16px 6%',
          }}
        >
          {hasOlder ? (
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10 }}>
              <button type="button" onClick={loadOlder} disabled={loadingOlder} style={chipButton}>
                <ChevronUp size={14} /> {loadingOlder ? 'Loading…' : 'Load older messages'}
              </button>
            </div>
          ) : null}
          {loading ? (
            <p style={{ textAlign: 'center', color: W.muted, fontSize: 13, marginTop: 40 }}>Loading messages…</p>
          ) : messages && messages.length === 0 ? (
            <p style={{ textAlign: 'center', color: W.muted, fontSize: 13, marginTop: 40 }}>No messages recorded in this chat yet.</p>
          ) : (
            messages?.map((m, i) => {
              const prev = messages[i - 1];
              const newDay = !prev || dayKeyOf(prev.timestamp) !== dayKeyOf(m.timestamp);
              return (
                <Fragment key={m.id}>
                  {newDay ? (
                    <div style={{ display: 'flex', justifyContent: 'center', margin: '12px 0 8px' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: W.muted, background: W.surface, borderRadius: 8, padding: '4px 10px', boxShadow: '0 1px 1px rgba(0,0,0,0.05)' }}>
                        {dayChip(m.timestamp)}
                      </span>
                    </div>
                  ) : null}
                  <Bubble m={m} />
                </Fragment>
              );
            })
          )}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '10px 14px',
            paddingBottom: isMobile ? 'calc(10px + env(safe-area-inset-bottom, 0px))' : 10,
            background: W.surface,
            borderTop: `1px solid ${W.border}`,
            color: W.muted,
            fontSize: 12.5,
            flexShrink: 0,
          }}
        >
          <Lock size={13} /> Read-only. {numberLabel} replies from their own phone.
        </div>
      </div>

      {infoOpen ? (
        <ContactPanel
          conversation={conversation}
          name={name}
          numberLabel={numberLabel}
          lead={lead}
          messages={messages ?? []}
          overlay={isMobile}
          onClose={() => setInfoOpen(false)}
        />
      ) : null}
    </div>
  );
}

const iconButton: React.CSSProperties = {
  width: 36,
  height: 36,
  borderRadius: 10,
  border: 'none',
  background: 'transparent',
  color: W.muted,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flexShrink: 0,
};

const chipButton: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 12.5,
  fontWeight: 700,
  color: W.tealInk,
  background: W.surface,
  border: `1px solid ${W.border}`,
  borderRadius: 999,
  padding: '6px 14px',
  cursor: 'pointer',
};

function Bubble({ m }: { m: WaMessage }) {
  const out = m.direction === 'out';
  const shown = m.editedText ?? m.text;
  const isNote = m.originalId && (m.type === 'edit' || m.type === 'revoke');
  return (
    <div style={{ display: 'flex', justifyContent: out ? 'flex-end' : 'flex-start', margin: '3px 0' }}>
      <div
        style={{
          maxWidth: 'min(75%, 560px)',
          background: out ? W.bubbleOut : W.bubbleIn,
          color: W.ink,
          borderRadius: out ? '12px 4px 12px 12px' : '4px 12px 12px 12px',
          padding: '7px 10px 5px',
          boxShadow: '0 1px 1px rgba(0,0,0,0.06)',
          fontSize: 14,
          lineHeight: 1.45,
          wordBreak: 'break-word',
          whiteSpace: 'pre-wrap',
        }}
      >
        {m.revoked ? (
          <Tag icon={<Ban size={12} />} tone="red">Deleted by {out ? 'the employee' : 'the customer'} — kept here</Tag>
        ) : null}
        {m.editedText != null && !m.revoked ? <Tag icon={<Pencil size={12} />} tone="amber">Edited</Tag> : null}
        {m.viewOnce ? <Tag icon={<EyeOff size={12} />} tone="muted">View-once — WhatsApp does not share its content</Tag> : null}

        {isNote ? (
          <span style={{ fontStyle: 'italic', color: W.muted }}>{typeLabel(m.type)}{shown ? `: ${shown}` : ''}</span>
        ) : m.media ? (
          <MediaView m={m} />
        ) : m.type === 'location' ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <MapPin size={14} />
            <a href={`https://maps.google.com/?q=${encodeURIComponent(m.text)}`} target="_blank" rel="noreferrer" style={{ color: W.tealInk }}>
              {m.text || 'Location'}
            </a>
          </span>
        ) : !shown ? (
          <span style={{ fontStyle: 'italic', color: W.muted }}>
            {m.type === 'unsupported' && m.unsupportedType ? typeLabel(m.unsupportedType) : typeLabel(m.type)}
            {m.errorText ? <span style={{ display: 'block', fontSize: 12, fontStyle: 'normal' }}>{m.errorText}</span> : null}
          </span>
        ) : null}

        {shown && !isNote && m.type !== 'location' ? (
          <div style={m.revoked ? { textDecoration: 'line-through', color: W.muted } : undefined}>{m.media ? <div style={{ marginTop: 4 }}>{shown}</div> : shown}</div>
        ) : null}
        {m.editedText != null && m.text && m.text !== m.editedText ? (
          <div style={{ fontSize: 12, color: W.muted, marginTop: 2 }}>Originally: {m.text}</div>
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 4, fontSize: 11, color: W.faint, marginTop: 2 }}>
          {m.source === 'history' ? <span>imported ·</span> : null}
          {clock(m.timestamp)}
          {out ? (
            m.status === 'read' ? <CheckCheck size={14} color="var(--brand-2)" aria-label="Read" /> : m.status === 'delivered' ? <CheckCheck size={14} aria-label="Delivered" /> : <Check size={14} aria-label="Sent" />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function Tag({ icon, tone, children }: { icon: React.ReactNode; tone: 'red' | 'amber' | 'muted'; children: React.ReactNode }) {
  const colors = { red: [W.redInk, W.redBg], amber: [W.amberInk, W.amberBg], muted: [W.muted, W.tint] }[tone];
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, fontWeight: 600, color: colors[0], background: colors[1], borderRadius: 6, padding: '1px 6px', marginBottom: 4 }}>
      {icon}
      {children}
    </div>
  );
}

function MediaView({ m }: { m: WaMessage }) {
  const { getIdToken } = useAuth();
  const media = m.media!;
  const [answer, setAnswer] = useState<{ id: string; a: MediaAnswer } | null>(null);

  useEffect(() => {
    if (IS_DEMO) return;
    let alive = true;
    loadMedia({ id: media.id, phone: m.phoneNumberId ?? '', msg: m.id }, getIdToken).then((a) => {
      if (alive) setAnswer({ id: media.id, a });
    });
    return () => {
      alive = false;
    };
  }, [media.id, m.phoneNumberId, m.id, getIdToken]);

  const label = typeLabel(m.type);
  if (IS_DEMO) return <MediaBox>{label} — files are not shown in the demo</MediaBox>;
  const a = answer?.id === media.id ? answer.a : null;
  if (!a) return <MediaBox>Loading {label.toLowerCase()}…</MediaBox>;
  if ('error' in a) return <MediaBox>{label}: {a.error}</MediaBox>;

  const type = a.type || media.mimeType || '';
  if (m.type === 'image' || m.type === 'sticker' || type.startsWith('image/')) {
    return (
      <a href={a.url} target="_blank" rel="noreferrer">
        {/* eslint-disable-next-line @next/next/no-img-element -- a signed Storage link, not an optimisable asset */}
        <img src={a.url} alt={m.text || 'Photo'} style={{ display: 'block', maxWidth: '100%', maxHeight: 320, borderRadius: 8 }} />
      </a>
    );
  }
  if (m.type === 'audio' || m.type === 'voice' || type.startsWith('audio/')) {
    return <audio controls src={a.url} style={{ width: 260, maxWidth: '100%' }} />;
  }
  if (m.type === 'video' || type.startsWith('video/')) {
    return <video controls src={a.url} style={{ display: 'block', maxWidth: '100%', maxHeight: 320, borderRadius: 8 }} />;
  }
  return (
    <a href={a.url} target="_blank" rel="noreferrer" download={media.filename ?? undefined} style={{ display: 'flex', alignItems: 'center', gap: 8, color: W.tealInk, fontWeight: 600, textDecoration: 'none' }}>
      <FileText size={18} /> {media.filename || label} <Download size={14} />
    </a>
  );
}

function MediaBox({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 13, color: W.muted, background: W.tint, borderRadius: 8, padding: '10px 12px', fontStyle: 'italic' }}>{children}</div>;
}

function ContactPanel({
  conversation,
  name,
  numberLabel,
  lead,
  messages,
  overlay,
  onClose,
}: {
  conversation: WaConversation;
  name: string;
  numberLabel: string;
  lead: Lead | null;
  messages: WaMessage[];
  overlay: boolean;
  onClose: () => void;
}) {
  const incoming = messages.filter((m) => m.direction === 'in').length;
  const deleted = messages.filter((m) => m.revoked).length;
  const edited = messages.filter((m) => m.editedText != null).length;
  const digits = conversation.customer.replace(/\D/g, '');

  return (
    <aside
      aria-label="Contact details"
      style={{
        ...(overlay ? { position: 'absolute', inset: 0, zIndex: 5 } : { width: 320, flexShrink: 0, borderLeft: `1px solid ${W.border}` }),
        background: W.page,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', background: W.surface, borderBottom: `1px solid ${W.border}` }}>
        <button type="button" onClick={onClose} aria-label="Close contact details" style={iconButton}>
          <X size={18} />
        </button>
        <span style={{ fontWeight: 700, color: W.ink, fontSize: 15 }}>Contact</span>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ ...card, alignItems: 'center', textAlign: 'center' }}>
          <Avatar name={name} seed={conversation.customer} size={72} />
          <div style={{ fontWeight: 800, color: W.ink, fontSize: 17, marginTop: 10 }}>{name}</div>
          <div style={{ color: W.muted, fontSize: 13.5 }}>{formatWaPhone(conversation.customer)}</div>
          <a href={`https://wa.me/${digits}`} target="_blank" rel="noreferrer" style={{ marginTop: 8, color: W.tealInk, fontSize: 13, fontWeight: 700 }}>
            Open in WhatsApp
          </a>
        </div>

        <div style={card}>
          <div style={cardLabel}>In the CRM</div>
          {lead ? (
            <>
              <div style={{ fontWeight: 700, color: W.ink }}>{lead.name || 'Unnamed lead'}</div>
              <div style={{ fontSize: 13, color: W.body }}>Status: {statusLabel(lead.status)}</div>
              <div style={{ fontSize: 13, color: W.body }}>Held by: {lead.assigneeName || 'Nobody'}</div>
              <Link href={`/admin/leads?lead=${encodeURIComponent(lead.id)}`} style={{ marginTop: 6, color: W.tealInk, fontWeight: 700, fontSize: 13 }}>
                Open lead →
              </Link>
            </>
          ) : (
            <div style={{ fontSize: 13, color: W.muted }}>This number is not a lead in the CRM.</div>
          )}
        </div>

        <div style={card}>
          <div style={cardLabel}>Chat</div>
          <Row k="Employee's number" v={numberLabel} />
          <Row k="Messages loaded" v={String(messages.length)} />
          <Row k="From the customer" v={String(incoming)} />
          <Row k="Deleted" v={String(deleted)} />
          <Row k="Edited" v={String(edited)} />
        </div>
      </div>
    </aside>
  );
}

const card: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  background: W.surface,
  border: `1px solid ${W.border}`,
  borderRadius: 14,
  padding: 14,
};
const cardLabel: React.CSSProperties = { fontSize: 11, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase', color: W.label, marginBottom: 4 };

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13 }}>
      <span style={{ color: W.muted }}>{k}</span>
      <span style={{ color: W.ink, fontWeight: 600, textAlign: 'right' }}>{v}</span>
    </div>
  );
}
