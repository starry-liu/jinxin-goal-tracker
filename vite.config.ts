import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { shellWorker } from './scripts/pwa'
export default defineConfig({
  plugins: [vue(), shellWorker()],
  build: { outDir: 'dist/web' },
  server: { proxy: { '/api': 'http://localhost:8080' } },
})
