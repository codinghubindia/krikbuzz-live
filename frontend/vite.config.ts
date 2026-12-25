import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

/**
 * Stamps every hashed Vite JS/CSS/media asset into dist/sw.js with a content-hashed cache name
 * so offline reloads never miss bundles or receive index.html for asset URLs.
 */
function pwaPrecachePlugin(): Plugin {
  return {
    name: 'krikbuzz-pwa-precache',
    apply: 'build',
    closeBundle() {
      const distDir = resolve(__dirname, 'dist');
      const swPath = join(distDir, 'sw.js');
      if (!existsSync(swPath)) return;

      const assets = walkFiles(distDir)
        .map((f) => '/' + relative(distDir, f).replace(/\\/g, '/'))
        .filter((p) => p !== '/sw.js' && !p.endsWith('.map'))
        .sort();
      const shell = Array.from(new Set(['/', ...assets]));
      const hash = createHash('sha256').update(shell.join('|')).digest('hex').slice(0, 10);

      let sw = readFileSync(swPath, 'utf8');
      sw = sw.replace(
        /const CACHE_NAME = '[^']+';/,
        `const CACHE_NAME = 'krikbuzz-shell-${hash}';`,
      );
      sw = sw.replace(
        /const APP_SHELL = \[[^\]]*\];/,
        `const APP_SHELL = ${JSON.stringify(shell)};`,
      );
      writeFileSync(swPath, sw, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pwaPrecachePlugin()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:3000',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          charts: ['recharts'],
          motion: ['framer-motion'],
          query: ['@tanstack/react-query', 'zustand'],
        },
      },
    },
  },
});
