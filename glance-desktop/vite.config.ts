import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function stripCspInDev(): Plugin {
  return {
    name: 'strip-csp-in-dev',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(/\s*<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, '');
    },
  };
}

export default defineConfig({
  root: 'renderer',
  base: './',
  plugins: [react(), stripCspInDev()],
  build: {
    outDir: '../dist-renderer',
    emptyOutDir: true,
  },
});
