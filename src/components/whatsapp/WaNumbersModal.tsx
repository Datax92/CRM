'use client';

/**
 * Connected numbers: add one by its WhatsApp account id, name whose it is,
 * ask Meta for its history, stop recording it — and a check of what is still
 * missing on Meta's side, in words, so a silent monitor explains itself.
 */

import { useCallback, useState } from 'react';
import { CheckCircle2, AlertTriangle, Smartphone } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { OverlayPanel } from '@/components/ui/OverlayPanel';
import type { WaNumber } from '@/hooks/useWhatsAppMonitor';
import {
  checkWhatsAppSetup,
  connectWhatsAppNumber,
  disconnectWhatsAppNumber,
  renameWhatsAppNumber,
  requestWhatsAppHistory,
  type MonitorSetup,
} from '@/app/actions/whatsappMonitor';
import { formatWaPhone } from '@/lib/whatsappMonitor';
import { W } from './waChrome';

export function WaNumbersModal({ numbers, chatCounts, onClose }: { numbers: WaNumber[]; chatCounts: Map<string, number>; onClose: () => void }) {
  const { getIdToken } = useAuth();
  const [wabaId, setWabaId] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [setup, setSetup] = useState<MonitorSetup | null>(null);
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);

  const run = useCallback(
    async (key: string, work: (token: string) => Promise<{ ok: true; data?: unknown } | { ok: false; error: string }>, done: string) => {
      setBusy(key);
      setMessage(null);
      try {
        const result = await work(await getIdToken());
        setMessage(result.ok ? { ok: true, text: done } : { ok: false, text: result.error });
        return result.ok;
      } catch {
        setMessage({ ok: false, text: 'Could not reach the server. Try again.' });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [getIdToken]
  );

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = wabaId.trim();
    const name = label.trim();
    const ok = await run('connect', (t) => connectWhatsAppNumber(t, { wabaId: id, label: name }), 'Connected. New messages on this number will appear here.');
    if (ok) {
      setWabaId('');
      setLabel('');
    }
  };

  const check = async () => {
    setBusy('check');
    try {
      const result = await checkWhatsAppSetup(await getIdToken());
      if (result.ok) setSetup(result.data);
      else setMessage({ ok: false, text: result.error });
    } finally {
      setBusy(null);
    }
  };

  return (
    <OverlayPanel title="WhatsApp numbers" subtitle="Numbers whose chats the monitor records" icon={<Smartphone size={20} />} maxWidth={640} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, fontFamily: W.font, color: W.ink }}>
        {message ? (
          <div role="status" style={{ borderRadius: 10, padding: '10px 12px', fontSize: 13.5, background: message.ok ? W.tealTint : W.redBg, color: message.ok ? W.tealInk : W.redInk }}>
            {message.text}
          </div>
        ) : null}

        <section>
          <h3 style={sectionTitle}>Connected</h3>
          {numbers.length === 0 ? (
            <p style={{ fontSize: 13.5, color: W.muted }}>No number is connected yet, so nothing is being recorded.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {numbers.map((n) => (
                <div key={n.id} style={{ border: `1px solid ${W.border}`, borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {editing?.id === n.id ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const value = editing.label;
                        if (await run(`rename:${n.id}`, (t) => renameWhatsAppNumber(t, n.id, value), 'Name saved.')) setEditing(null);
                      }}
                      style={{ display: 'flex', gap: 8 }}
                    >
                      <input value={editing.label} onChange={(e) => setEditing({ id: n.id, label: e.target.value })} placeholder="Whose number is this?" style={input} autoFocus />
                      <button type="submit" disabled={busy !== null} style={primary}>Save</button>
                    </form>
                  ) : (
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div>
                        <div style={{ fontWeight: 700 }}>{n.label || n.verifiedName || 'Unnamed'}</div>
                        <div style={{ fontSize: 13, color: W.muted }}>
                          {formatWaPhone(n.displayNumber?.replace(/\s/g, ''))}
                          {chatCounts.has(n.id) ? ` · ${chatCounts.get(n.id)} chats loaded` : ''}
                        </div>
                        {n.historySync ? <div style={{ fontSize: 12, color: W.faint }}>History: {n.historySync}</div> : null}
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                        <button type="button" style={secondary} onClick={() => setEditing({ id: n.id, label: n.label ?? '' })}>Rename</button>
                        <button
                          type="button"
                          style={secondary}
                          disabled={busy !== null}
                          onClick={() => run(`history:${n.id}`, (t) => requestWhatsAppHistory(t, n.id), 'Asked Meta for the history. It arrives over the next minutes if Meta accepts.')}
                        >
                          Ask for history
                        </button>
                        <button
                          type="button"
                          style={{ ...secondary, color: W.redInk }}
                          disabled={busy !== null}
                          onClick={() => {
                            if (window.confirm(`Stop recording ${n.label || formatWaPhone(n.displayNumber)}? Chats already recorded are kept.`)) {
                              run(`disconnect:${n.id}`, (t) => disconnectWhatsAppNumber(t, n.id), 'No longer recording that number. Its chats are kept.');
                            }
                          }}
                        >
                          Stop recording
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h3 style={sectionTitle}>Connect a number</h3>
          <p style={{ fontSize: 13, color: W.muted, marginBottom: 10, lineHeight: 1.5 }}>
            The number must use the <b>WhatsApp Business app</b> and already be linked to Meta&apos;s Cloud API (Coexistence — through Make, or
            Meta&apos;s signup, where the employee scans a QR code in their app). Paste its WhatsApp account id (WABA id) from Meta Business
            Settings → Accounts → WhatsApp accounts.
          </p>
          <form onSubmit={connect} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input value={wabaId} onChange={(e) => setWabaId(e.target.value)} placeholder="WhatsApp account id, e.g. 106227469025089" inputMode="numeric" style={input} />
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Whose number? e.g. Sana (Sales)" style={input} />
            <button type="submit" disabled={busy !== null || !wabaId.trim()} style={{ ...primary, alignSelf: 'flex-start' }}>
              {busy === 'connect' ? 'Connecting…' : 'Connect'}
            </button>
          </form>
        </section>

        <section>
          <h3 style={sectionTitle}>Setup check</h3>
          <button type="button" onClick={check} disabled={busy !== null} style={secondary}>
            {busy === 'check' ? 'Checking…' : 'Check what is missing'}
          </button>
          {setup ? (
            <ul style={{ listStyle: 'none', padding: 0, margin: '10px 0 0', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13.5 }}>
              <Check ok={setup.tokenSet} good="The WhatsApp token is set on the server." bad="WHATSAPP_ACCESS_TOKEN is not set — files and connecting will not work." />
              {'error' in setup.webhook ? (
                <Check ok={false} good="" bad={`Could not read the app's webhook: ${setup.webhook.error}`} />
              ) : (
                <>
                  <Check ok={setup.webhook.active} good="The app's WhatsApp webhook is active." bad="The app has no active WhatsApp webhook." />
                  <Check
                    ok={setup.webhook.missing.length === 0}
                    good="Every field the monitor needs is subscribed."
                    bad={`Subscribe these webhook fields in the Meta app dashboard: ${setup.webhook.missing.join(', ')}.`}
                  />
                </>
              )}
            </ul>
          ) : null}
        </section>
      </div>
    </OverlayPanel>
  );
}

function Check({ ok, good, bad }: { ok: boolean; good: string; bad: string }) {
  return (
    <li style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: ok ? W.tealInk : W.redInk }}>
      {ok ? <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} /> : <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />}
      <span>{ok ? good : bad}</span>
    </li>
  );
}

const sectionTitle: React.CSSProperties = { fontSize: 12, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase', color: W.label, margin: '0 0 8px', fontFamily: W.font };
// 16px so iOS Safari does not zoom on focus.
const input: React.CSSProperties = { flex: 1, fontSize: 16, padding: '10px 12px', borderRadius: 10, border: `1px solid ${W.border}`, background: W.field, color: W.ink, minWidth: 0 };
const primary: React.CSSProperties = { fontSize: 14, fontWeight: 700, padding: '10px 18px', borderRadius: 10, border: 'none', background: W.tealInk, color: '#fff', cursor: 'pointer' };
const secondary: React.CSSProperties = { fontSize: 13, fontWeight: 700, padding: '7px 12px', borderRadius: 9, border: `1px solid ${W.border}`, background: W.surface, color: W.tealInk, cursor: 'pointer' };
