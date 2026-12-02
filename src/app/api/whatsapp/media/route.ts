import { NextResponse, after } from 'next/server';
import { Readable } from 'node:stream';
import { requireAdmin } from '@/lib/firebase/serverAuth';
import { meterReads } from '@/lib/server/readMeter';
import {
  MediaGone,
  downloadFromMeta,
  readSavedFile,
  savedCopy,
  signedLink,
  storeCopy,
} from '@/lib/server/whatsappMonitor';

/**
 * WhatsApp monitor media, admin only.
 *
 * POST { items: [{ id, phone, msg }] } (up to 50) →
 *   { items: { [mediaId]: { url, type, size } | { proxy: true } | { error, gone? } } }
 *   Signed links to the copies in Storage, so the browser loads photos and
 *   voice notes straight from Storage. A file with no copy yet is fetched from
 *   Meta and saved first. `proxy` means no copy could be made (Storage off):
 *   fetch that one through GET instead.
 *
 * GET ?id={mediaId}&phone={phoneNumberId}&msg={messageId}
 *   The file itself — the saved copy, else straight from Meta (and saved). The
 *   WhatsApp token never reaches the browser.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const GONE = 'WhatsApp deleted this file (it keeps media for 7 days) before the monitor saved a copy.';

async function admitted(request: Request): Promise<string | null> {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  try {
    await requireAdmin(token);
    return null;
  } catch (err) {
    return (err as Error).message || 'Only an administrator can read WhatsApp media.';
  }
}

type Link = { url: string; type: string; size: number } | { proxy: true } | { error: string; gone?: boolean };

async function linkFor(mediaId: string, phoneId: string, messageId: string): Promise<Link> {
  let copy;
  try {
    copy = await savedCopy(mediaId);
  } catch {
    return { proxy: true }; // Storage unreachable or not switched on
  }
  if (!copy) {
    let file;
    try {
      file = await downloadFromMeta(mediaId, phoneId);
    } catch (err) {
      return err instanceof MediaGone ? { gone: true, error: GONE } : { error: (err as Error).message };
    }
    try {
      copy = await storeCopy(messageId, mediaId, file);
    } catch (err) {
      console.error('[whatsapp-media] save failed', (err as Error).message);
      return { proxy: true };
    }
  }
  try {
    const { url } = await signedLink(mediaId);
    return { url, type: copy.contentType, size: copy.size };
  } catch (err) {
    console.error('[whatsapp-media] signing failed', (err as Error).message);
    return { proxy: true };
  }
}

export async function POST(request: Request) {
  return meterReads('api:whatsapp-media', async () => {
    const refused = await admitted(request);
    if (refused) return NextResponse.json({ error: refused }, { status: 403 });

    const body = (await request.json().catch(() => ({}))) as { items?: Array<{ id?: unknown; phone?: unknown; msg?: unknown }> };
    const items = (Array.isArray(body.items) ? body.items : [])
      .filter((i) => /^\d+$/.test(String(i?.id ?? '')))
      .slice(0, 50);

    const links: Record<string, Link> = {};
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const i = items[next++];
        links[String(i.id)] = await linkFor(String(i.id), String(i.phone ?? ''), String(i.msg ?? ''));
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
    return NextResponse.json({ items: links });
  });
}

export async function GET(request: Request) {
  return meterReads('api:whatsapp-media', async () => {
    const refused = await admitted(request);
    if (refused) return NextResponse.json({ error: refused }, { status: 403 });

    const params = new URL(request.url).searchParams;
    const mediaId = params.get('id') || '';
    const phoneId = params.get('phone') || '';
    const messageId = params.get('msg') || '';
    if (!/^\d+$/.test(mediaId)) return NextResponse.json({ error: 'Missing media id' }, { status: 400 });

    try {
      const copy = await savedCopy(mediaId);
      if (copy) {
        return new Response(Readable.toWeb(readSavedFile(mediaId)) as ReadableStream, {
          headers: { 'content-type': copy.contentType, 'content-length': String(copy.size), 'cache-control': 'private, max-age=86400' },
        });
      }
    } catch (err) {
      console.error('[whatsapp-media] storage read failed', (err as Error).message);
    }

    try {
      const file = await downloadFromMeta(mediaId, phoneId);
      after(() => storeCopy(messageId, mediaId, file).then(() => undefined, (err) => console.error('[whatsapp-media] save failed', err.message)));
      return new Response(new Uint8Array(file.body), {
        headers: { 'content-type': file.contentType, 'content-length': String(file.body.length), 'cache-control': 'private, max-age=3600' },
      });
    } catch (err) {
      if (err instanceof MediaGone) return NextResponse.json({ error: GONE }, { status: 410 });
      return NextResponse.json({ error: (err as Error).message }, { status: 502 });
    }
  });
}
