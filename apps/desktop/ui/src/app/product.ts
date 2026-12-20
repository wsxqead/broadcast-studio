// Product identity: single source apps/desktop/product.json (also read by the
// native build). Do not write names anywhere else.
//   PRODUCT_NAME  internal development name (data folders, credentials, logs) — not user-visible text
//   user-visible names: brand/brand.ts (displayName / displayNameKo)
import product from '../../../product.json';

export const PRODUCT_NAME: string = product.name;
export const PRODUCT_VERSION: string = product.version;
