import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [
      { find: 'switchboard', replacement: new URL('./src/switchboard.tsx', import.meta.url).pathname },
      {
        find: /^(base|chat|docs|github|projects|shell|term)\/lib\/(.*)$/,
        replacement: new URL('../template/modules/$1/cards/lib/$2', import.meta.url).pathname,
      },
    ],
    dedupe: ['react', 'react-dom'],
  },
  oxc: { jsx: { runtime: 'automatic' } },
  server: { fs: { allow: ['..'] }, strictPort: true },
  build: { target: 'esnext' },
  clearScreen: false,
})
