import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // three.js весит ~560 КБ, а Rapier (-compat) — ~4 МБ: внутри него WebAssembly,
    // встроенный в JS как base64. В gzip всё вместе ≈1.8 МБ — для 3D-сцены нормально,
    // модели солдат всё равно будут весить больше. Поднимаем порог, чтобы сборка не ругалась.
    chunkSizeWarningLimit: 6000,
  },
});
