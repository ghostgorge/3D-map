import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { templateCompilerOptions } from '@tresjs/core'

export default defineConfig({
  plugins: [
    // templateCompilerOptions stops Vue from warning about <TresXxx> custom elements
    vue({ ...templateCompilerOptions }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5178,
    host: '127.0.0.1',
    // 开发期把 /api（含 WebSocket）转发给 server/，前端用同源地址即可，不需要 CORS
    proxy: {
      '/api': { target: process.env.VITE_API_PROXY || 'http://127.0.0.1:3100', ws: true },
      // 高德安全密钥代理（后端附加 jscode）
      '/_AMapService': { target: process.env.VITE_API_PROXY || 'http://127.0.0.1:3100' },
    },
  },
})
