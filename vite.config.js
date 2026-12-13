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
  build: {
    rollupOptions: {
      output: {
        // 把体积大、几乎不变的依赖拆成独立 chunk：业务代码改动后，
        // 浏览器仍可命中 three / postprocessing 的缓存，不必重新下载 ~1MB。
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('/three/')) return 'three'
          if (id.includes('/postprocessing/')) return 'postprocessing'
          // 其余（vue / tres / vueuse 等）互相引用，合成一块避免循环 chunk
          return 'vendor'
        },
      },
    },
    // three 本体压缩后就有 ~700KB，按库拆分后单块超 500KB 属预期
    chunkSizeWarningLimit: 800,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
  },
  server: {
    port: 5178,
    host: '127.0.0.1',
  },
})
