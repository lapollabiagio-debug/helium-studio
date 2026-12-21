import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { geminiProxyPlugin } from './server/geminiProxy.ts';

export default defineConfig({
  plugins: [react(), geminiProxyPlugin()],
  server: {
    host: true,
    port: 5173,
    strictPort: false,
    allowedHosts: true,
    cors: true,
  },
  preview: {
    host: true,
    port: 5173,
    allowedHosts: true,
    cors: true,
  },
});
