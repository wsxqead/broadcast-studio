import { useId } from 'react';
import { BRAND_NAME_EN } from './brand';

/**
 * OF monogram (brand proposal A, D-90): a ring cut open at the top right and
 * an F whose top bar leaves through the gap. Single colour (currentColor via
 * --color-brand by default), so it works in both themes and on any surface.
 */
export function BrandMark({ size = 20, title }: { size?: number; title?: string }) {
  const id = `of-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
          <rect width="64" height="64" fill="#fff" />
          <path d="M26 10.5h46v16H26z" fill="#000" />
        </mask>
      </defs>
      <circle cx="32" cy="32" r="25" fill="none" stroke="currentColor" strokeWidth="10" mask={`url(#${id})`} />
      <path d="M22 14h42v9H31v9h19v9H31v11h-9z" fill="currentColor" />
    </svg>
  );
}

/** Mark + "Onframe" wordmark (Latin, as designed; the Korean name is shown in About). */
export function BrandLockup({ size = 20 }: { size?: number }) {
  return (
    <span className="brand-lockup">
      <BrandMark size={size} />
      <span className="brand-lockup__word">{BRAND_NAME_EN}</span>
    </span>
  );
}
