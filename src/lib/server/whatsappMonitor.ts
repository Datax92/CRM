/**
 * WhatsApp monitor — the write side. See `lib/whatsappMonitor` for the model.
 *
 * Called from `/api/webhooks/meta` for every `whatsapp_business_account`
 * delivery, beside the lead intake (which is unchanged). **Only numbers the
 * admin has connected are recorded** (`waNumbers`): the CRM app also receives
 * the company number's messages for lead intake, and the monitor should not
 * start storing a number nobody asked it to watch. The set is read once a
 * minute per warm server, not once per message.
 *
 * Every write is idempotent — a message's id is Meta's id, and a chat counts a
 * message once (`inChat` on the message) — so Meta redelivering after a non-2xx
 * cannot double anything.
 */

import { FieldValue, type DocumentReference } from 'firebase-admin/firestore';
import { adminDb, getAdminBucket } from '@/lib/firebase/server';
import { cached } from '@/lib/server/serverCache';
import { phoneKey } from '@/lib/dataBank';
import {
  mergePlans,
  numberSortKey,
  phoneNumberIdOf,
  planChange,
  type ChangePlan,
  type ChatUpdate,
  type HistoryLatest,
} from '@/lib/whatsappMonitor';

export const WA = {
  numbers: 'waNumbers',
  conversations: 'waConversations',
  messages: 'waMessages',
  contacts: 'waContacts',
} as const;

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v21.0'}`;

/** The phone number ids being monitored. */
export function monitoredNumbers(): Promise<Set<string>> {
  return cached('waNumbers:ids', 60_000, async () => {
    const snap = await adminDb.collection(WA.numbers).select().get();
    return new Set(snap.docs.map((d) => d.id));
  });
}

export interface ArchiveJob {
  messageId: string;
  mediaId: string;
  phoneNumberId: string | null;
}

type Body = {
  entry?: Array<{ id?: string; changes?: Array<{ field?: string; value?: Record<string, unknown> }> }>;
};

/**
 * Records one `whatsapp_business_account` delivery. Returns the media still to
 * copy, which the route does after answering Meta.
 */
export async function recordWhatsAppDelivery(body: Body): Promise<ArchiveJob[]> {
  const watched = await monitoredNumbers();
  if (watched.size === 0) return [];

  const plans: ChangePlan[] = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      const phoneId = phoneNumberIdOf(value);
      if (!phoneId || !watched.has(phoneId)) continue;
      plans.push(planChange(String(entry.id ?? ''), String(change.field ?? ''), value));
    }
  }
  if (plans.length === 0) return [];
  const plan = mergePlans(plans);

  await commitMessages(plan);
  await applyChats(plan.chats);
  await applyHistory(plan.history);
  await commitContacts(plan);
  if (plan.historyStatus) {
    await adminDb.collection(WA.numbers).doc(plan.historyStatus.phoneNumberId).set(
      { historySync: plan.historyStatus.status, updatedAt: FieldValue.serverTimestamp() },
      { merge: true }
    );
  }

  return plan.messages
    .filter((m) => m.archive)
    .map((m) => ({ messageId: m.id, mediaId: m.archive!.mediaId, phoneNumberId: m.archive!.phoneNumberId }));
}

/** Firestore batches cap at 500; a history import can be thousands. */
async function commitMessages(plan: ChangePlan): Promise<void> {
  const writes = plan.messages;
  for (let i = 0; i < writes.length; i += 400) {
    const batch = adminDb.batch();
    for (const w of writes.slice(i, i + 400)) {
      const data: Record<string, unknown> = { ...w.data };
      if (w.stampReceived) data.receivedAt = FieldValue.serverTimestamp();
      if (w.edit) data.edits = FieldValue.arrayUnion(w.edit);
      batch.set(adminDb.collection(WA.messages).doc(w.id), data, { merge: true });
    }
    await batch.commit();
  }
}

async function commitContacts(plan: ChangePlan): Promise<void> {
  for (let i = 0; i < plan.contacts.length; i += 400) {
    const batch = adminDb.batch();
    for (const c of plan.contacts.slice(i, i + 400)) {
      batch.set(
        adminDb.collection(WA.contacts).doc(c.id),
        { ...c, customerKey: phoneKey(c.phone), updatedAt: FieldValue.serverTimestamp() },
        { merge: true }
      );
    }
    await batch.commit();
  }
}

async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Moves each chat up for its live messages, one transaction per message. A
 * chat's last message only moves forward, so a late, older delivery never
 * replaces a newer one; a message delivered twice is counted once.
 */
async function applyChats(chats: ChatUpdate[]): Promise<void> {
  const byChat = new Map<string, ChatUpdate[]>();
  for (const c of chats) byChat.set(c.conversationId, [...(byChat.get(c.conversationId) ?? []), c]);
  await eachLimit([...byChat.values()], 8, async (list) => {
    for (const c of list) await applyChat(c);
  });
}

async function applyChat(c: ChatUpdate): Promise<void> {
  const chatRef = adminDb.collection(WA.conversations).doc(c.conversationId);
  const msgRef = adminDb.collection(WA.messages).doc(c.messageId);
  await adminDb.runTransaction(async (tx) => {
    const [chat, msg] = await tx.getAll(chatRef as DocumentReference, msgRef as DocumentReference);
    if (msg.get('inChat')) return;
    const currentAt: Date | null = chat.get('lastAt')?.toDate?.() ?? null;
    const newer = !currentAt || c.at >= currentAt;
    tx.set(
      chatRef,
      {
        wabaId: c.wabaId,
        phoneNumberId: c.phoneNumberId,
        businessNumber: c.businessNumber,
        customer: c.customer,
        customerKey: phoneKey(c.customer),
        updatedAt: FieldValue.serverTimestamp(),
        ...(c.customerName ? { customerName: c.customerName } : {}),
        ...(newer
          ? {
              lastMessage: c.lastMessage,
              lastDirection: c.direction,
              lastAt: c.at,
              numberSortKey: numberSortKey(c.phoneNumberId ?? 'unknown', c.at, c.conversationId),
              ...(c.direction === 'in' ? { unread: FieldValue.increment(1) } : {}),
              ...(c.direction === 'out' ? { unread: 0, lastReplyAt: c.at } : {}),
            }
          : {}),
      },
      { merge: true }
    );
    tx.set(msgRef, { inChat: true }, { merge: true });
  });
}

/** Creates chats that exist only in history, and moves an existing one only
 *  when the imported message is newer than what it shows. */
async function applyHistory(latest: HistoryLatest[]): Promise<void> {
  await eachLimit(latest, 10, async (last) => {
    const ref = adminDb.collection(WA.conversations).doc(last.conversationId);
    await adminDb.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      const currentAt: Date | null = current.get('lastAt')?.toDate?.() ?? null;
      if (currentAt && currentAt >= last.at) return;
      tx.set(
        ref,
        {
          wabaId: last.wabaId,
          phoneNumberId: last.phoneNumberId,
          businessNumber: last.businessNumber,
          customer: last.customer,
          customerKey: phoneKey(last.customer),
          lastMessage: last.lastMessage,
          lastDirection: last.direction,
          lastAt: last.at,
          numberSortKey: numberSortKey(last.phoneNumberId ?? 'unknown', last.at, last.conversationId),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  });
}

// ---- Media ------------------------------------------------------------------

/** Meta no longer has the file (expired or deleted); retrying cannot help. */
export class MediaGone extends Error {}

/** The token that reads a number's media and manages its account. A system
 *  user of the CRM app with `whatsapp_business_management` and
 *  `whatsapp_business_messaging`. */
export function whatsappToken(): string | null {
  return process.env.WHATSAPP_ACCESS_TOKEN || null;
}

const mediaPath = (mediaId: string) => `whatsapp-media/${mediaId}`;

export interface SavedCopy {
  contentType: string;
  size: number;
}

export async function savedCopy(mediaId: string): Promise<SavedCopy | null> {
  try {
    const [meta] = await getAdminBucket().file(mediaPath(mediaId)).getMetadata();
    return { contentType: String(meta.contentType || 'application/octet-stream'), size: Number(meta.size) || 0 };
  } catch (err) {
    if ((err as { code?: number }).code === 404) return null;
    throw err;
  }
}

export async function downloadFromMeta(mediaId: string, phoneId: string | null): Promise<{ body: Buffer; contentType: string }> {
  const token = whatsappToken();
  if (!token) throw new Error('WHATSAPP_ACCESS_TOKEN is not set on the server.');
  const url = new URL(`${GRAPH}/${mediaId}`);
  if (phoneId && /^\d+$/.test(phoneId)) url.searchParams.set('phone_number_id', phoneId);
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const meta = (await res.json().catch(() => ({}))) as { url?: string; mime_type?: string; error?: { code?: number; message?: string } };
  if (!res.ok || !meta.url) {
    if (res.status === 404 || meta.error?.code === 100) throw new MediaGone('WhatsApp no longer has this file.');
    throw new Error(meta.error?.message || 'Could not look up the file.');
  }
  // Meta's media host answers an HTML error page with status 200 when there is
  // no User-Agent, so send one and refuse anything that is not the file.
  const file = await fetch(meta.url, { headers: { authorization: `Bearer ${token}`, 'user-agent': 'CRM/1.0 (WhatsApp monitor)' } });
  const type = (file.headers.get('content-type') || '').toLowerCase();
  if (!file.ok || type.includes('text/html') || type.includes('application/json')) {
    throw new Error(`File download failed (${file.status}).`);
  }
  return { body: Buffer.from(await file.arrayBuffer()), contentType: meta.mime_type || type || 'application/octet-stream' };
}

export async function storeCopy(messageId: string, mediaId: string, file: { body: Buffer; contentType: string }): Promise<SavedCopy> {
  await getAdminBucket().file(mediaPath(mediaId)).save(file.body, {
    contentType: file.contentType,
    resumable: false,
    metadata: { cacheControl: 'private, max-age=604800, immutable' },
  });
  const copy = { contentType: file.contentType, size: file.body.length };
  await markSaved(messageId, mediaId, copy);
  return copy;
}

async function markSaved(messageId: string, mediaId: string, copy: SavedCopy): Promise<void> {
  if (!messageId) return;
  const ref = adminDb.collection(WA.messages).doc(messageId);
  const current = (await ref.get()).data();
  if (current?.media?.id !== mediaId) return;
  await ref.set(
    {
      archive: { mediaId, path: mediaPath(mediaId), contentType: copy.contentType, size: copy.size, savedAt: FieldValue.serverTimestamp() },
      archivePending: FieldValue.delete(),
      archiveError: FieldValue.delete(),
    },
    { merge: true }
  );
}

/** Makes sure one message's file has a copy. */
export async function archiveMedia(job: ArchiveJob): Promise<'saved' | 'gone' | 'failed'> {
  try {
    const existing = await savedCopy(job.mediaId);
    if (existing) await markSaved(job.messageId, job.mediaId, existing);
    else await storeCopy(job.messageId, job.mediaId, await downloadFromMeta(job.mediaId, job.phoneNumberId));
    return 'saved';
  } catch (err) {
    const gone = err instanceof MediaGone;
    if (!gone) console.error('[whatsapp] media copy failed', job.messageId, (err as Error).message);
    await adminDb
      .collection(WA.messages)
      .doc(job.messageId)
      .set(
        {
          archiveError: gone ? 'gone' : String((err as Error).message || err).slice(0, 300),
          archiveTries: FieldValue.increment(1),
          ...(gone ? { archivePending: FieldValue.delete() } : {}),
        },
        { merge: true }
      )
      .catch(() => {});
    return gone ? 'gone' : 'failed';
  }
}

/** Copies a list of files a few at a time until it or the time runs out;
 *  whatever is left stays `archivePending` for the next sweep. */
export async function archiveAll(jobs: ArchiveJob[], deadline = Infinity) {
  const results = { saved: 0, gone: 0, failed: 0, left: 0 };
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && Date.now() < deadline) results[await archiveMedia(jobs[next++])] += 1;
  };
  await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
  results.left = jobs.length - next;
  return results;
}

/** A link to the saved copy, valid seven days. Rounded to a three-day window
 *  so the same file gets the same link for days and the browser caches it. */
export async function signedLink(mediaId: string): Promise<{ url: string; expiresAt: number }> {
  const windowMs = 3 * 86_400_000;
  const accessibleAt = Math.floor(Date.now() / windowMs) * windowMs;
  const expires = accessibleAt + 7 * 86_400_000;
  const [url] = await getAdminBucket()
    .file(mediaPath(mediaId))
    .getSignedUrl({ version: 'v4', action: 'read', accessibleAt, expires });
  return { url, expiresAt: expires };
}

export function readSavedFile(mediaId: string) {
  return getAdminBucket().file(mediaPath(mediaId)).createReadStream();
}

// ---- Graph -------------------------------------------------------------------

export async function graph<T = Record<string, unknown>>(
  path: string,
  { token, method = 'GET', query, body }: { token: string; method?: string; query?: Record<string, string>; body?: unknown }
): Promise<T> {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: { error_user_msg?: string; message?: string } };
  if (!res.ok || data.error) {
    throw new Error(data.error?.error_user_msg || data.error?.message || `Meta answered ${res.status} on ${path}`);
  }
  return data as T;
}
