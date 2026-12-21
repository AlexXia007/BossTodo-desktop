import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import { fileURLToPath } from 'node:url'

const rendererRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  plugins: [vue()],
  base: './',
  root: rendererRoot,
  server: {
    host: '127.0.0.1'
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    emptyOutDir: true,
    rollupOptions: {
      input: { main: resolve(rendererRoot, 'index.html') },
      output: {
        manualChunks(id) {
          if (!id.replace(/\\/g, '/').includes('/node_modules/')) return undefined
          return 'vendor'
        }
      }
    }
  },
  resolve: {
    alias: { '@': resolve(rendererRoot, 'src') }
  }
})
