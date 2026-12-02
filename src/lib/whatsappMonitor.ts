/**
 * WhatsApp monitor — the pure half (owner, 2026-12-02: "admin should be able to
 * access all the WhatsApp messages of employees or numbers added").
 *
 * Ported from the OS Travel portal's monitor. Employees keep using the WhatsApp
 * Business app on their phones (Coexistence); Meta copies every message to the
 * CRM app's webhook, `/api/webhooks/meta`, under four fields:
 *
 *   messages             a customer wrote to the number (plus delivery statuses)
 *   smb_message_echoes   the employee replied from the phone app
 *   history              the one-time import of up to ~6 months, after linking
 *   smb_app_state_sync   the phone's saved contacts
 *
 * This module turns one change into a **plan** — plain data, no Firestore — so
 * every rule here is unit-tested under the raw `--experimental-strip-types`
 * loader. It imports nothing for that reason. `lib/server/whatsappMonitor`
 * turns the plan into writes.
 *
 * Collections (all server-written, admin-read):
 *   waNumbers/{phoneNumberId}        a connected number, and whose it is
 *   waConversations/{phoneId}_{wa}   one chat: last message, unread, lead key
 *   waMessages/{messageId}           one message; id = Meta's, so redelivery is a no-op
 *   waContacts/{phoneId}_{phone}     the phone's address book
 */

/** Sort keys page a chat's messages, and one number's chats, newest first.
 *  A range on one field is served by Firestore's automatic single-field index,
 *  so no composite index is needed. `{group}~{epoch ms, 13 digits}~{doc id}` —
 *  the id keeps keys unique, since WhatsApp times are whole seconds. */
const stamp = (at: Date) => String(at.getTime()).padStart(13, '0');
export const messageSortKey = (conversationId: string, at: Date, messageId: string) =>
  `${conversationId}~${stamp(at)}~${messageId}`;
export const numberSortKey = (phoneNumberId: string, at: Date, conversationId: string) =>
  `${phoneNumberId}~${stamp(at)}~${conversationId}`;
/** The Firestore range covering one group's keys. */
export const sortKeyRange = (group: string): [string, string] => [`${group}~`, `${group}~`];

export const conversationIdOf = (phoneNumberId: string | null, customer: string) =>
  `${phoneNumberId ?? 'unknown'}_${customer}`;

export type Direction = 'in' | 'out';
export type MessageSource = 'customer' | 'business_app' | 'history';

export interface WaMedia {
  id: string;
  mimeType: string | null;
  filename: string | null;
}

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const str = (v: unknown): string => (v == null ? '' : String(v));

/** Meta sends seconds since the epoch, as a string. Missing → now. */
export function toDate(ts: unknown): Date {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
}

/** What a message says, for any type: the caption, the button, the emoji. */
export function extractText(m: Raw): string {
  const type = str(m.type);
  const body = obj(m[type]);
  switch (type) {
    case 'text':
      return str(obj(m.text).body);
    case 'image':
    case 'video':
    case 'document':
      return str(body.caption) || str(obj(m.document).filename);
    case 'button':
      return str(obj(m.button).text);
    case 'interactive': {
      const i = obj(m.interactive);
      return (
        str(obj(i.button_reply).title) ||
        str(obj(i.list_reply).title) ||
        str(obj(i.nfm_reply).body) ||
        str(obj(i.nfm_reply).name) ||
        str(obj(i.body).text)
      );
    }
    case 'reaction':
      return str(obj(m.reaction).emoji);
    case 'location': {
      const l = obj(m.location);
      return str(l.name) || str(l.address) || `${str(l.latitude)},${str(l.longitude)}`;
    }
    case 'contacts':
      return (Array.isArray(m.contacts) ? m.contacts : [])
        .map((c) => {
          const card = obj(c);
          const phones = Array.isArray(card.phones) ? card.phones : [];
          return [str(obj(card.name).formatted_name), str(obj(phones[0]).phone)].filter(Boolean).join(' ');
        })
        .join(', ');
    case 'edit':
      return obj(m.edit).message ? extractText(obj(obj(m.edit).message)) : '';
    case 'revoke':
      return '';
    default:
      // A type added after this was written: whatever text it carries.
      return str(body.body || body.text || body.caption || body.title || body.name);
  }
}

/** The file a message carries, or null. Meta deletes it after 7 days, which is
 *  why the server copies it to Storage the moment the webhook delivers it. */
export function extractMedia(m: Raw): WaMedia | null {
  const media = obj(m[str(m.type)]);
  if (!media.id) return null;
  return {
    id: str(media.id),
    mimeType: media.mime_type ? str(media.mime_type) : null,
    filename: media.filename ? str(media.filename) : null,
  };
}

/** View-once photos arrive without content; flag anything that names them so
 *  the monitor can say what was sent rather than showing an empty bubble. */
export function isViewOnce(m: Raw): boolean {
  return (
    m.view_once === true ||
    obj(m[str(m.type)]).view_once === true ||
    /view.?once/i.test(`${str(obj(m.unsupported).type)} ${JSON.stringify(m.errors ?? [])}`)
  );
}

const KNOWN_TYPES = new Set([
  'text', 'image', 'video', 'audio', 'voice', 'document', 'sticker', 'location', 'contacts',
  'reaction', 'interactive', 'button', 'media_placeholder', 'edit', 'revoke',
]);

/** One message document to merge. `edit` is appended to the message's `edits`
 *  history (an arrayUnion), which plain data cannot express. */
export interface MessageWrite {
  id: string;
  data: Raw;
  /** Fields the server stamps with its own clock. */
  stampReceived?: boolean;
  edit?: { text: string; at: Date };
  /** The media still needs copying to Storage. */
  archive?: { mediaId: string; phoneNumberId: string | null };
}

/** A live message moving its chat up, applied in a transaction after the
 *  messages are saved so a redelivery is counted once. */
export interface ChatUpdate {
  conversationId: string;
  messageId: string;
  wabaId: string;
  phoneNumberId: string | null;
  businessNumber: string | null;
  customer: string;
  customerName: string | null;
  direction: Direction;
  source: MessageSource;
  at: Date;
  lastMessage: string;
}

/** History's newest message per chat, applied only if newer than the chat's. */
export interface HistoryLatest {
  conversationId: string;
  wabaId: string;
  phoneNumberId: string | null;
  businessNumber: string | null;
  customer: string;
  direction: Direction;
  at: Date;
  lastMessage: string;
}

export interface ContactWrite {
  id: string;
  phoneNumberId: string | null;
  phone: string;
  name: string | null;
  removed: boolean;
}

export interface ChangePlan {
  messages: MessageWrite[];
  chats: ChatUpdate[];
  history: HistoryLatest[];
  contacts: ContactWrite[];
  /** Progress or refusal of the history import, per number. */
  historyStatus: { phoneNumberId: string; status: string } | null;
}

export const emptyPlan = (): ChangePlan => ({ messages: [], chats: [], history: [], contacts: [], historyStatus: null });

/** The number a change is about — Meta names it in `metadata`. */
export function phoneNumberIdOf(value: Raw): string | null {
  const id = obj(value.metadata).phone_number_id;
  return id ? str(id) : null;
}

/** The fields this monitor needs subscribed on the app's webhook. */
export const MONITOR_FIELDS = ['messages', 'smb_message_echoes', 'history', 'smb_app_state_sync'] as const;

/**
 * Turns one webhook change into a plan.
 *
 * The lead intake (`splitCloudApiMessages` → `fileWhatsAppMessage`) reads the
 * same `messages` change independently; this never decides whether something
 * is a lead, only what was said.
 */
export function planChange(wabaId: string, field: string, value: Raw): ChangePlan {
  const plan = emptyPlan();
  const phoneNumberId = phoneNumberIdOf(value);
  const businessNumber = obj(value.metadata).display_phone_number
    ? str(obj(value.metadata).display_phone_number)
    : null;
  const base = { wabaId, phoneNumberId, businessNumber };

  if (field === 'messages') {
    const names = new Map<string, string>();
    for (const c of Array.isArray(value.contacts) ? value.contacts : []) {
      const card = obj(c);
      const name = str(obj(card.profile).name);
      if (card.wa_id && name) names.set(str(card.wa_id), name);
    }
    for (const raw of Array.isArray(value.messages) ? value.messages : []) {
      const m = obj(raw);
      const customer = str(m.from);
      if (!customer || !m.id) continue;
      addMessage(plan, base, m, { customer, customerName: names.get(customer) ?? null, direction: 'in', source: 'customer' });
    }
    for (const raw of Array.isArray(value.statuses) ? value.statuses : []) {
      const s = obj(raw);
      if (!s.id) continue;
      plan.messages.push({
        id: str(s.id),
        data: { status: str(s.status), statusAt: toDate(s.timestamp), ...(s.errors ? { errors: s.errors } : {}) },
      });
    }
  }

  // The employee replied from the Business app on their phone.
  if (field === 'smb_message_echoes') {
    for (const raw of Array.isArray(value.message_echoes) ? value.message_echoes : []) {
      const m = obj(raw);
      const customer = str(m.to);
      if (!customer || !m.id) continue;
      addMessage(plan, base, m, { customer, customerName: null, direction: 'out', source: 'business_app' });
    }
  }

  // The one-time import. Messages are written one by one; each chat moves once,
  // to its newest imported message, and only if that is newer than what it has.
  if (field === 'history') {
    const latest = new Map<string, HistoryLatest>();
    for (const rawH of Array.isArray(value.history) ? value.history : []) {
      const h = obj(rawH);
      const errors = Array.isArray(h.errors) ? h.errors.map(obj) : [];
      if (phoneNumberId && errors.length) {
        const e = errors[0];
        plan.historyStatus = { phoneNumberId, status: `declined: ${str(e.message || e.title || e.code)}` };
      } else if (phoneNumberId && h.metadata) {
        plan.historyStatus = { phoneNumberId, status: `receiving: ${str(obj(h.metadata).progress ?? '?')}%` };
      }
      for (const rawT of Array.isArray(h.threads) ? h.threads : []) {
        const thread = obj(rawT);
        const customer = str(thread.id);
        if (!customer) continue;
        for (const rawM of Array.isArray(thread.messages) ? thread.messages : []) {
          const m = obj(rawM);
          if (!m.id) continue;
          const direction: Direction = str(m.from) !== customer ? 'out' : 'in';
          addMessage(plan, base, m, { customer, customerName: null, direction, source: 'history', withChat: false });
          const conversationId = conversationIdOf(phoneNumberId, customer);
          const at = toDate(m.timestamp);
          const prev = latest.get(conversationId);
          if (!prev || at > prev.at) {
            latest.set(conversationId, {
              conversationId, ...base, customer, direction, at,
              lastMessage: extractText(m) || `[${str(m.type)}]`,
            });
          }
        }
      }
    }
    plan.history = [...latest.values()];

    // Media in history first arrives as an empty placeholder; the file follows
    // in a later webhook under the same id. Only the content is written, so who
    // it is from and when stay as they were.
    for (const raw of Array.isArray(value.messages) ? value.messages : []) {
      const m = obj(raw);
      if (!m.id || !m.type || m.type === 'media_placeholder') continue;
      const media = extractMedia(m);
      plan.messages.push({
        id: str(m.id),
        data: { type: str(m.type), text: extractText(m), media, ...(media ? { phoneNumberId, archivePending: true } : {}) },
        ...(media ? { archive: { mediaId: media.id, phoneNumberId } } : {}),
      });
    }
  }

  if (field === 'smb_app_state_sync') {
    for (const raw of Array.isArray(value.state_sync) ? value.state_sync : []) {
      const s = obj(raw);
      const contact = obj(s.contact);
      const phone = str(contact.phone_number);
      if (!phone) continue;
      plan.contacts.push({
        id: `${phoneNumberId ?? 'unknown'}_${phone}`,
        phoneNumberId,
        phone,
        name: str(contact.full_name || contact.first_name) || null,
        removed: s.action === 'remove',
      });
    }
  }

  return plan;
}

function addMessage(
  plan: ChangePlan,
  base: { wabaId: string; phoneNumberId: string | null; businessNumber: string | null },
  m: Raw,
  opts: { customer: string; customerName: string | null; direction: Direction; source: MessageSource; withChat?: boolean }
): void {
  const { customer, direction, source } = opts;
  const id = str(m.id);
  const type = str(m.type);
  const at = toDate(m.timestamp);
  const text = extractText(m);
  const conversationId = conversationIdOf(base.phoneNumberId, customer);
  const sortKey = messageSortKey(conversationId, at, id);
  const common = { ...base, id, conversationId, customer, direction, source, timestamp: at, sortKey };

  // An edit or a delete changes the message it points at. Kept as its own
  // hidden record as well, so nothing is lost; an edit leaves the original
  // wording in `text` and puts the new one in `editedText`.
  const originalId = str(obj(m.edit).original_message_id || obj(m.revoke).original_message_id);
  if ((type === 'edit' || type === 'revoke') && originalId) {
    const editedMedia = type === 'edit' ? extractMedia(obj(obj(m.edit).message)) : null;
    plan.messages.push(
      type === 'edit'
        ? {
            id: originalId,
            data: {
              editedText: text, edited: true, editedAt: at,
              ...(editedMedia ? { media: editedMedia, phoneNumberId: base.phoneNumberId, archivePending: true } : {}),
            },
            edit: { text, at },
            ...(editedMedia ? { archive: { mediaId: editedMedia.id, phoneNumberId: base.phoneNumberId } } : {}),
          }
        : { id: originalId, data: { revoked: true, revokedAt: at } },
      { id, data: { ...common, type, originalId, text }, stampReceived: true }
    );
    return;
  }

  const media = extractMedia(m);
  const viewOnce = isViewOnce(m);
  const errors = Array.isArray(m.errors) ? m.errors.map(obj) : [];
  plan.messages.push({
    id,
    stampReceived: true,
    data: {
      ...common,
      type,
      text,
      media,
      ...(media ? { archivePending: true } : {}),
      ...(viewOnce ? { viewOnce: true } : {}),
      ...(type === 'unsupported' ? { unsupportedType: str(obj(m.unsupported).type) || null } : {}),
      ...(errors.length
        ? { errors: errors.map((e) => ({ code: e.code ?? null, title: str(e.title || e.message) || null, details: str(obj(e.error_data).details) || null })) }
        : {}),
      // Types not read yet keep their content, so they can be shown later.
      ...(!text && !KNOWN_TYPES.has(type) && m[type] ? { raw: JSON.stringify(m[type]).slice(0, 2000) } : {}),
    },
    ...(media ? { archive: { mediaId: media.id, phoneNumberId: base.phoneNumberId } } : {}),
  });

  if (opts.withChat !== false) {
    plan.chats.push({
      conversationId, messageId: id, ...base, customer,
      customerName: opts.customerName, direction, source, at,
      lastMessage: text || (viewOnce ? '[view_once]' : `[${type}]`),
    });
  }
}

/** Merges several changes' plans into one. */
export function mergePlans(plans: ChangePlan[]): ChangePlan {
  const out = emptyPlan();
  for (const p of plans) {
    out.messages.push(...p.messages);
    out.chats.push(...p.chats);
    out.history.push(...p.history);
    out.contacts.push(...p.contacts);
    if (p.historyStatus) out.historyStatus = p.historyStatus;
  }
  return out;
}

// ---- Reading, shared by the screen ------------------------------------------

/** The customer spoke last and nobody has answered. History never sets an
 *  unread count, so old imported chats do not count as waiting. */
export const isAwaiting = (c: { lastDirection?: string | null; unread?: number | null } | null | undefined): boolean =>
  c?.lastDirection === 'in' && Number(c.unread) > 0;

export const TYPE_LABEL: Record<string, string> = {
  image: 'Photo', video: 'Video', audio: 'Voice message', voice: 'Voice message',
  document: 'Document', sticker: 'Sticker', location: 'Location', contacts: 'Contact card',
  reaction: 'Reaction', interactive: 'Reply', button: 'Button reply',
  unsupported: 'Unsupported message', errors: 'A message WhatsApp could not copy', media_placeholder: 'Photo or file from chat history',
  edit: 'Edited a message', revoke: 'Deleted a message', view_once: 'View-once message',
  poll: 'Poll', poll_creation: 'Poll', poll_update: 'Poll vote', pin: 'Pinned a message',
  group_invite: 'Group invite', gif: 'GIF', order: 'Order', template: 'Template message',
};

export function typeLabel(type: string | null | undefined): string {
  if (!type) return 'Message';
  return TYPE_LABEL[type] ?? `${type.charAt(0).toUpperCase()}${type.slice(1).replace(/_/g, ' ')} message`;
}

/** A chat row's preview: `[image]` becomes "Photo". */
export function previewText(lastMessage: string | null | undefined): string {
  const s = String(lastMessage ?? '');
  const m = /^\[([a-z_]+)\]$/.exec(s);
  return m ? typeLabel(m[1]) : s;
}

export const formatWaPhone = (n: string | null | undefined): string =>
  n ? `+${String(n).replace(/^\+/, '')}` : 'Unknown';
