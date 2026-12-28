import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const target = process.env.BUYER_API_TARGET || 'http://127.0.0.1:8003';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  server: {
    proxy: { '/api': target },
  },
  preview: {
    proxy: { '/api': target },
  },
});
