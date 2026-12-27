import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  plugins: [vue(), viteSingleFile()],
  base: './',
  build: { outDir: 'output', assetsInlineLimit: 1000000, cssCodeSplit: false, target: 'es2022' },
});
