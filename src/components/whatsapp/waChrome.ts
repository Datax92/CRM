/**
 * The WhatsApp monitor's look: the CRM's teal (`directoryChrome`'s `E`), with
 * WhatsApp's own conventions where people expect them — incoming bubbles on
 * the left in white, the employee's replies on the right in a pale teal, date
 * chips between days, ticks for delivery.
 */
import { E } from '@/components/employees/directoryChrome';

export const W = {
  ...E,
  chatGround: 'var(--paper-2)',
  bubbleIn: '#ffffff',
  bubbleOut: 'var(--brand-wash)',
  selected: 'var(--rule-2)',
  unopened: 'var(--brand-wash)',
  badge: 'var(--brand)',
} as const;

const KARACHI = 'Asia/Karachi';
const CLOCK = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: KARACHI });
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: KARACHI });
const SHORT = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: KARACHI });
const LONG = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: KARACHI });
const DAY = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: KARACHI });

export const dayKeyOf = (ms: number) => DAY.format(new Date(ms));
export const clock = (ms: number | null) => (ms ? CLOCK.format(new Date(ms)) : '');

function dayDiff(ms: number): number {
  const a = Date.parse(`${dayKeyOf(Date.now())}T00:00:00Z`);
  const b = Date.parse(`${dayKeyOf(ms)}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}

/** Chat list: 14:05 / Yesterday / Monday / 12/03/2026, as WhatsApp does. */
export function listTime(ms: number | null): string {
  if (!ms) return '';
  const d = dayDiff(ms);
  if (d === 0) return clock(ms);
  if (d === 1) return 'Yesterday';
  if (d < 7) return WEEKDAY.format(new Date(ms));
  return SHORT.format(new Date(ms));
}

/** Date chips between messages. */
export function dayChip(ms: number): string {
  const d = dayDiff(ms);
  if (d === 0) return 'Today';
  if (d === 1) return 'Yesterday';
  if (d < 7) return WEEKDAY.format(new Date(ms));
  return LONG.format(new Date(ms));
}

export const isTodayMs = (ms: number | null) => Boolean(ms) && dayDiff(ms as number) === 0;

const AVATAR = ['var(--brand)', 'var(--brand-2)', 'var(--warn)', 'var(--bad)', '#6b5ca5', '#4f8a4a', '#8a4f7d', '#2f6d8a'];
export function avatarColor(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR[h % AVATAR.length];
}

export function initials(name: string): string {
  const clean = name.replace(/[^\p{L}\p{N} ]/gu, '').trim();
  if (!clean) return '#';
  const parts = clean.split(/\s+/);
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** A short two-tone ping, generated so no audio file is needed. */
let audio: AudioContext | null = null;
export function playPing(): void {
  try {
    audio ||= new AudioContext();
    const now = audio.currentTime;
    [880, 1320].forEach((freq, i) => {
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = now + i * 0.12;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
      osc.connect(gain).connect(audio!.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
  } catch {
    // No audio; the popup still shows.
  }
}
