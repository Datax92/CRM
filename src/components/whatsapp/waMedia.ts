'use client';

/**
 * Loads WhatsApp files for the monitor. Requests are batched (one POST for
 * every bubble that mounts within 60ms) and remembered for the session, so
 * scrolling a chat back and forth asks the server once per file.
 *
 * The answer is a signed Storage link, or — when Storage is not available —
 * the file fetched through `/api/whatsapp/media` with the admin's token and
 * turned into an object URL.
 */

export type MediaAnswer = { url: string; type?: string } | { error: string; gone?: boolean };

type Item = { id: string; phone: string; msg: string };
type Token = () => Promise<string>;

const answers = new Map<string, Promise<MediaAnswer>>();
const queue: Array<{ item: Item; resolve: (a: MediaAnswer) => void }> = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let tokenOf: Token | null = null;

async function proxied(item: Item, getToken: Token): Promise<MediaAnswer> {
  const params = new URLSearchParams({ id: item.id, phone: item.phone, msg: item.msg });
  const res = await fetch(`/api/whatsapp/media?${params}`, { headers: { authorization: `Bearer ${await getToken()}` } });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { error: body.error || `Could not load the file (${res.status}).`, gone: res.status === 410 };
  }
  const blob = await res.blob();
  return { url: URL.createObjectURL(blob), type: blob.type };
}

async function flush(): Promise<void> {
  timer = null;
  const batch = queue.splice(0, 50);
  if (queue.length) timer = setTimeout(flush, 0);
  const getToken = tokenOf;
  if (!getToken || batch.length === 0) return;
  try {
    const res = await fetch('/api/whatsapp/media', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await getToken()}` },
      body: JSON.stringify({ items: batch.map((b) => b.item) }),
    });
    const data = (await res.json().catch(() => ({}))) as { items?: Record<string, Record<string, unknown>>; error?: string };
    for (const { item, resolve } of batch) {
      const a = data.items?.[item.id];
      if (!res.ok || !a) resolve({ error: data.error || 'Could not load the file.' });
      else if (a.proxy) proxied(item, getToken).then(resolve, () => resolve({ error: 'Could not load the file.' }));
      else if (a.url) resolve({ url: String(a.url), type: a.type ? String(a.type) : undefined });
      else resolve({ error: String(a.error || 'Could not load the file.'), gone: a.gone === true });
    }
  } catch {
    for (const { resolve } of batch) resolve({ error: 'Could not reach the server.' });
  }
}

export function loadMedia(item: Item, getToken: Token): Promise<MediaAnswer> {
  tokenOf = getToken;
  const known = answers.get(item.id);
  if (known) return known;
  const p = new Promise<MediaAnswer>((resolve) => {
    queue.push({ item, resolve });
    if (!timer) timer = setTimeout(flush, 60);
  });
  // A failure is not remembered: the next look tries again.
  p.then((a) => {
    if ('error' in a && !a.gone) answers.delete(item.id);
  });
  answers.set(item.id, p);
  return p;
}
