// Minimal typing of the one Node API the CSS rule tests use (tokens.test.ts). The UI itself
// never imports node:fs; adding @types/node only for this would be a new dependency.
declare module 'node:fs' {
  export function readFileSync(path: URL, encoding: 'utf8'): string;
}
