import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const DAEMON_PORT = process.env.SOUPZ_REMOTE_PORT || '7533';
const DAEMON_TARGET = `http://localhost:${DAEMON_PORT}`;

export default defineConfig(({ mode }) => ({
  // Do not publish the builder's VITE_* settings, live stall snapshot or API-caching worker.
  envPrefix: mode === 'daemon' ? 'SOUPZ_BUNDLE_' : 'VITE_',
  publicDir: mode === 'daemon' ? false : 'public',
  plugins: [react(), mode === 'daemon' && {
    name: 'daemon-shell',
    transformIndexHtml(html) {
      return html.replace(/<!-- Service Worker Registration -->[\s\S]*?<\/script>/, '');
    },
    generateBundle() {
      for (const file of ['public/manifest.json', 'tts.html']) {
        this.emitFile({ type: 'asset', fileName: file.split('/').pop(), source: readFileSync(new URL(file, import.meta.url)) });
      }
    },
  }],
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom/client'],
  },
  server: {
    host: true,
    port: 5173,
    allowedHosts: ['.trycloudflare.com', '.ngrok-free.app', '.ngrok.io'],
    proxy: {
      '/api': { target: DAEMON_TARGET, changeOrigin: true },
      '/health': { target: DAEMON_TARGET, changeOrigin: true },
      '/command': { target: DAEMON_TARGET, changeOrigin: true },
      '/pair': { target: DAEMON_TARGET, changeOrigin: true },
    },
  },
  build: {
    outDir: mode === 'daemon' ? 'build' : 'dist',
    sourcemap: false,
    target: 'es2020',
    minify: 'esbuild',
    cssMinify: true,
    rollupOptions: {
      output: {
        manualChunks: {
          'monaco': ['@monaco-editor/react'],
          'supabase': ['@supabase/supabase-js'],
          'vendor': ['react', 'react-dom'],
          'charts': ['recharts'],
          'icons': ['lucide-react'],
          'motion': ['framer-motion'],
        },
      },
    },
  },
}))
