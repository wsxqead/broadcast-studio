// Phase 9.0: test scenarios and diagnostics are compiled only into the
// development server and the "test-bundle" build (`npm run build:test`).
// In the product build (`npm run build`) this is the literal `false`, so the
// dynamic import of ./testing/TestLayer is removed and no *Test.tsx reaches dist/.
export const TEST_BUNDLE: boolean = import.meta.env.DEV || import.meta.env.MODE === 'test-bundle';

/** Query parameters that select test scenarios; always empty in the product build. */
export const testQuery = new URLSearchParams(TEST_BUNDLE ? window.location.search : '');
