import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { templateCompilerOptions } from '@tresjs/core'

/**
 * 城市包：VITE_CITY 选 cities/<id>/（默认 dongchangfu）。
 * 这里只做两件事：启动时检查城市包存在；把 index.html 里的 %CITY_*% 换成该城市的品牌文字，
 * 首屏标题和启动页在 JS 加载前就是对的。数据本身由 src/data/cityPackage.js 加载。
 */
function cityPackage(mode) {
  const id = loadEnv(mode, process.cwd(), 'VITE_').VITE_CITY?.trim() || 'dongchangfu'
  const file = fileURLToPath(new URL(`./cities/${id}/city.json`, import.meta.url))
  if (!existsSync(file)) {
    const have = readdirSync(fileURLToPath(new URL('./cities', import.meta.url)))
    throw new Error(`VITE_CITY=${id}：找不到 cities/${id}/city.json（现有：${have.join('、')}）`)
  }
  const city = JSON.parse(readFileSync(file, 'utf8'))
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  return {
    name: 'city-package-html',
    transformIndexHtml: (html) =>
      html.replaceAll('%CITY_TITLE%', esc(city.brand.title)).replaceAll('%CITY_NAME%', esc(city.name)),
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [
    cityPackage(mode),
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
}))
