import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => ({
  server: {
    proxy: { '/api': loadEnv(mode, process.cwd(), 'CHALK_').CHALK_LOCAL_API_ORIGIN || 'http://127.0.0.1:55439' },
  },
  build: {
    rolldownOptions: {
      input: [
        fileURLToPath(new URL('./index.html', import.meta.url)),
        fileURLToPath(new URL('./app/index.html', import.meta.url)),
        fileURLToPath(new URL('./privacy/index.html', import.meta.url)),
      ],
    },
  },
}))
