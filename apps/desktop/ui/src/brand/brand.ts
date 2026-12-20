// Onframe brand: the single place for user-visible product names and brand
// colours (Phase 11, D-92). Names come from apps/desktop/product.json.
// Internal identifiers (id, name, install/data paths, credential names) are NOT
// changed here and stay as they are until a separate decision (D-87, D-92).
import product from '../../../product.json';
import { useLang } from '../i18n';

export const BRAND_NAME_EN: string = product.displayName; // "Onframe"
export const BRAND_NAME_KO: string = product.displayNameKo; // "온프레임"

/** Brand colours (D-90). The UI itself reads them from theme/tokens.css (--color-brand). */
export const BRAND_COLOR = { dark: '#4A67FF', light: '#2845F5' } as const;

/** Product name for the current UI language. */
export function useBrandName(): string {
  return useLang() === 'ko' ? BRAND_NAME_KO : BRAND_NAME_EN;
}
