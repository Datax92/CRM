import { COMPANY } from '@/lib/brand';

/** The Mahziyar mark: the logo's two arched towers, drawn in the theme's colours. */
export function BrandMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" width={size} height={size} role="img" aria-label={COMPANY}>
      <rect x="2" y="2" width="44" height="44" rx="11" fill="var(--brand)" />
      <path d="M11 37V19l8-6 6 4.5" fill="none" stroke="var(--hl)" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 37V22l3-2.2" fill="none" stroke="var(--hl)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M25 37V17.5l6-4.5 6 4.5V37" fill="none" stroke="#fff" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M31 37V22" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

/** Mark and name side by side, for the sign-in screen. */
export function BrandLockup({ size = 44 }: { size?: number }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
      <BrandMark size={size} />
      <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.05, textAlign: 'left' }}>
        <b style={{ fontSize: size * 0.5, fontWeight: 700, letterSpacing: '-.02em', color: 'var(--ink)' }}>Mahziyar</b>
        <small style={{ fontSize: size * 0.27, fontWeight: 700, letterSpacing: '.18em', color: 'var(--brand-2)', textTransform: 'uppercase' }}>
          Group
        </small>
      </span>
    </span>
  );
}
