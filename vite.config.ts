import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const backend = 'http://127.0.0.1:4174'

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5175,
    strictPort: true,
    proxy: {
      '/api': backend,
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4175,
    strictPort: true,
    proxy: {
      '/api': backend,
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
})
