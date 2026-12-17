import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// npm run ui:build writes to src/dashboard/app. npm run ui has hot reload and needs npm start running.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../src/dashboard/app', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4000',
      '/photos': 'http://localhost:4000',
    },
  },
});
