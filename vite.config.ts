import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { engine } from './engine/engine.mjs';

export default defineConfig({
  plugins: [react(), tailwindcss(), engine()],
  // Not Vite's default 5173, which other local projects tend to occupy.
  server: { port: 5180, watch: { ignored: ['**/engine/**'] } },
  preview: { port: 5180 },
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 1200 },
});
