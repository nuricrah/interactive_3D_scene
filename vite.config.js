import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // three.js сам по себе весит ~560 КБ (≈140 КБ в gzip) — это нормально,
    // поэтому поднимаем порог, чтобы сборка не ругалась предупреждением.
    chunkSizeWarningLimit: 1000,
  },
});
