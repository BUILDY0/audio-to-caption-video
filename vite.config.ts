import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  root: 'web',
  publicDir: '../public',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      // Do not proxy /api.ts: that is the GUI's own JavaScript module.
      '/api/': 'http://127.0.0.1:3001',
      '/media': 'http://127.0.0.1:3001',
      '/presets': 'http://127.0.0.1:3001',
      '/outputs': 'http://127.0.0.1:3001',
    },
  },
  build: { outDir: '../dist', emptyOutDir: true },
});
