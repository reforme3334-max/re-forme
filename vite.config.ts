import crypto from 'crypto';
import fs from 'fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function getSwPushVersionHash(): string {
  try {
    const content = fs.readFileSync(path.resolve(__dirname, 'public/sw-push.js'));
    return crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
  } catch {
    return 'dev';
  }
}

function injectTopLevelSyncPushImport(code: string): string {
  const hash = getSwPushVersionHash();
  const header = `/* sw-push top-level sync registration (sha256:${hash}) */\nimportScripts('/sw-push.js');\n`;
  const cleaned = code
    .replace(/\/\* sw-push top-level sync registration \([^)]*\) \*\/\s*/g, '')
    .replace(/importScripts\(["']\/sw-push\.js["']\)\s*[,;]?/g, '');
  return header + cleaned;
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  const disableHmr = process.env.DISABLE_HMR === 'true' || env.DISABLE_HMR === 'true';
  return {
    plugins: [
      {
        name: 'disable-hmr-client-ws',
        apply: 'serve',
        transform(code, id) {
          if (!disableHmr) return null;
          const normalizedId = id.replace(/\\/g, '/');
          if (normalizedId.endsWith('/vite/dist/client/client.mjs')) {
            return {
              code: code
                .replace(
                  'transport.connect(createHMRHandler(handleMessage));',
                  '/* HMR disabled: WebSocket transport connection skipped */'
                )
                .replace(
                  'throw new Error("send was called before connect");',
                  'return; /* HMR disabled */'
                )
                .replace(
                  'throw new Error("invoke was called before connect");',
                  'return; /* HMR disabled */'
                )
                .replace('ws.send(JSON.stringify(data));', 'ws?.send(JSON.stringify(data));'),
              map: null,
            };
          }
          return null;
        },
      },
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'icon.svg'],
        manifest: {
          id: '/',
          name: 'Re Forme Center',
          short_name: 'ReForme',
          description: 'Centre de kinésithérapie ReForme — Suivi des séances, douleur EVA et rendez-vous.',
          theme_color: '#10b981',
          background_color: '#ffffff',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '/',
          scope: '/',
          lang: 'fr',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: ['sw-push.js', 'assets/aistudio/**'],
          navigateFallbackDenylist: [/^\/api\//],
          maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          navigateFallbackAllowlist: [/^\/__pwa_dev_offline__$/],
        },
      }),
      {
        name: 'reforme-sync-push-sw',
        enforce: 'post',
        transform(code, id) {
          const normalizedId = id.replace(/\\/g, '/');
          if (normalizedId.includes('dev-sw.js')) {
            return {
              code: injectTopLevelSyncPushImport(code),
              map: null,
            };
          }
          return null;
        },
        closeBundle: {
          sequential: true,
          order: 'post',
          handler() {
            const distSwPath = path.resolve(__dirname, 'dist/sw.js');
            if (fs.existsSync(distSwPath)) {
              const raw = fs.readFileSync(distSwPath, 'utf8');
              fs.writeFileSync(distSwPath, injectTopLevelSyncPushImport(raw), 'utf8');
            }
          },
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
              return 'react-vendor';
            }
            if (id.includes('@supabase/')) {
              return 'supabase-vendor';
            }
            if (id.includes('recharts') || id.includes('d3-')) {
              return 'charts-vendor';
            }
            if (id.includes('motion')) {
              return 'motion-vendor';
            }
            if (id.includes('lucide-react') || id.includes('date-fns') || id.includes('zod')) {
              return 'ui-vendor';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      allowedHosts: true,
      hmr: process.env.DISABLE_HMR !== 'true',
    },
    preview: {
      port: 3000,
      host: '0.0.0.0',
      allowedHosts: true,
    },
  };
});
