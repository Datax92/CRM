import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/firebase/serverAuth';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase/server';
import { meterReads } from '@/lib/server/readMeter';
import { WA, archiveAll, type ArchiveJob } from '@/lib/server/whatsappMonitor';

/**
 * Retries WhatsApp files whose copy failed when the webhook delivered them
 * (`archivePending`). The monitor calls it when it opens, at most once an hour
 * per browser, and again while it reports more left. Meta keeps a file 7
 * days, so a retry within that window still saves it.
 *
 * Costs one read when nothing is pending — the equality query on one field is
 * served by Firestore's automatic index.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const BATCH = 60;

export async function POST(request: Request) {
  return meterReads('api:whatsapp-archive', async () => {
    const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    try {
      await requireAdmin(token);
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 403 });
    }

    const snap = await adminDb.collection(WA.messages).where('archivePending', '==', true).limit(BATCH).get();
    // Five failed tries is a file that will not come; stop asking for it, or a
    // full batch of them would keep the monitor re-running this for ever.
    const spent = snap.docs.filter((d) => Number(d.get('archiveTries') ?? 0) >= 5);
    if (spent.length) {
      const batch = adminDb.batch();
      for (const d of spent) batch.update(d.ref, { archivePending: FieldValue.delete() });
      await batch.commit();
    }
    const jobs: ArchiveJob[] = snap.docs
      .filter((d) => Number(d.get('archiveTries') ?? 0) < 5)
      .map((d) => ({ messageId: d.id, mediaId: String(d.get('media.id') ?? ''), phoneNumberId: d.get('phoneNumberId') ?? null }))
      .filter((j) => j.mediaId);
    if (jobs.length === 0) return NextResponse.json({ ok: true, pending: 0, more: false });

    const results = await archiveAll(jobs, Date.now() + 40_000);
    return NextResponse.json({ ok: true, pending: jobs.length, ...results, more: snap.size === BATCH || results.left > 0 });
  });
}
