import { defineConfig, loadEnv } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const port = process.env.PORT || loadEnv(mode, process.cwd(), '').PORT || 3001;
  return {
    root: 'client',
    plugins: [tailwindcss()],
    build: { outDir: '../dist', emptyOutDir: true },
    server: { proxy: { '/api': { target: `http://127.0.0.1:${port}`, changeOrigin: false } } },
  };
});
