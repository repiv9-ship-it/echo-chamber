import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // allowedHosts: lets a phone reach the dev server through an HTTPS tunnel (needed for push notifications).
  // The dev server hands out project files. Never point a tunnel at it: use `npm run build` and `vite preview` (README).
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8787' }, fs: { deny: ['.env', '.env.*', '*.{crt,pem,key}', '**/.git/**', '**/backups/**', '**/supabase/**', '**/apps/server/**'] }, allowedHosts: ['.trycloudflare.com', '.ngrok-free.app', '.ngrok.app', '.loca.lt'] },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900 }
});
