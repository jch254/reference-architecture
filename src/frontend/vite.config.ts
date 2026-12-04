/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    coverage: {
      provider: 'v8',
      // Every source file counts, imported by a test or not.
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test-support.ts', 'src/main.tsx', 'src/**/types.ts'],
      reporter: ['text', 'text-summary', 'lcov'],
      // A floor a little under what the suite reaches, so a drop fails the run.
      thresholds: { statements: 93, branches: 85, functions: 90, lines: 93 },
    },
  },
});
