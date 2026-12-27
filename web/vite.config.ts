import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The TDZ server checks the Host and Origin headers, so the proxy must pass
// them through untouched (changeOrigin: false).
// Set TDZ_BACKEND to point the proxy at a server on another port.
const backend = process.env['TDZ_BACKEND'] ?? 'http://127.0.0.1:3333';
const proxy = {
  '/api': { target: backend, changeOrigin: false },
  '/kb': { target: backend, changeOrigin: false },
  '/ws': { target: backend, changeOrigin: false, ws: true },
};

// What the dev server may hand out from disk (its /@fs/ route reads any allowed file, and any
// page on this machine can ask it). Only what the app is built from: this package, the
// contract in ../shared, and installed packages. Never the repo root: ../data holds the
// database, session output and the environment the sessions were started with.
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const fs = {
  strict: true,
  allow: [path('.'), path('../shared'), path('../node_modules')],
  // A second lock should the allow list ever grow: Vite's own defaults, plus TDZ's state and settings.
  deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', path('../data') + '/**', 'tdz.config.json'],
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true, proxy, fs },
  preview: { port: 4173, strictPort: true, proxy },
  build: { outDir: 'dist', emptyOutDir: true },
});
