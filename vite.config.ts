import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The dashboard is a React app in web/. `npm run ui:build` writes it to src/dashboard/app,
// which the autopilot serves on http://localhost:4000. `npm run ui` runs it with hot reload
// on http://localhost:5173 while `npm start` is running.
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
