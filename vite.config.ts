import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Merkl's API only allows HTTPS origins; local dev and `vite preview` (http://localhost) go through a proxy.
const merklProxy = { '/merkl-api': { target: 'https://api.merkl.xyz', changeOrigin: true, rewrite: (path: string) => path.replace(/^\/merkl-api/, '') } }

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: merklProxy },
  preview: { proxy: merklProxy },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./app', import.meta.url)) },
  },
  build: {
    outDir: 'dist/web',
  },
})
