import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { engine } from './engine/engine.mjs';

/** "--mode web" makes a website that needs no program behind it, see src/target.ts. */
export default defineConfig(({ mode }) => {
  const isWebsite = mode === 'web';
  return {
    plugins: [react(), tailwindcss(), !isWebsite && engine()],
    // Works in any folder of a web server.
    base: isWebsite ? './' : '/',
    // Not Vite's default 5173, which other local projects tend to occupy.
    server: { port: 5180, watch: { ignored: ['**/engine/**'] } },
    preview: { port: 5180 },
    worker: { format: 'es' },
    build: {
      chunkSizeWarningLimit: 1200,
      outDir: isWebsite ? 'dist-web' : 'dist',
      // The licenses of the libraries have to come along with them.
      license: { fileName: 'licenses.txt' },
    },
  };
});
