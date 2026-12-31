import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Content-Security-Policy for the static build only (the dev server's React
// refresh needs an inline script). The control UI loads nothing from outside.
const csp: Plugin = {
  name: 'static-csp',
  apply: 'build',
  transformIndexHtml(html) {
    const policy =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
      "connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:* ws://localhost:* http://localhost:* wss: https:; object-src 'none'; base-uri 'none'; frame-src 'none'";
    return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
  },
};

// The UI is loaded by the native host from https://app.desktop.example/
// (static build) or from this dev server (npm run dev). Relative asset paths
// keep the static build independent of the host name.
export default defineConfig({
  plugins: [react(), csp],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // product.json and protocol.json live one level up (shared with C++).
    fs: { allow: ['..'] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
