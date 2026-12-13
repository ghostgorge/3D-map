/**
 * 浏览器冒烟测试：构建产物在真实 Chromium（软件 WebGL）里能否正常出图。
 *
 * 检查项：
 *   1. 无页面异常、无 console.error
 *   2. 画布缓冲尺寸 = 视口尺寸（历史上 0×0 / 子矩形黑块都栽在这里）
 *   3. EffectComposer 缓冲与画布同步（__composer.inSync）
 *   4. 渲染循环在跑，且黑帧率为 0 —— 复用页面自带的 ?diag=1 黑帧探针
 *
 * 用法：npm run build && npm run smoke
 * 依赖 playwright（CI 里临时安装；本地若全局可用也能直接跑）。
 */
import { createRequire } from 'node:module'
import { preview } from 'vite'

// 优先用项目内安装的 playwright；找不到时退回 CommonJS 解析（会读 NODE_PATH，
// 便于复用机器上全局安装的版本而不必写进 devDependencies）
let chromium
try {
  ;({ chromium } = await import('playwright'))
} catch {
  ;({ chromium } = createRequire(import.meta.url)('playwright'))
}

const VIEWPORT = { width: 1440, height: 810 }
const WARMUP_MS = 9000

const server = await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'warn' })
const url = server.resolvedUrls.local[0]

const browser = await chromium.launch({
  // 无 GPU 的 CI 机器上用 SwiftShader 软件渲染 WebGL
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const failures = []

try {
  const page = await browser.newPage({ viewport: VIEWPORT })
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`)
  })

  await page.goto(`${url}?diag=1`, { waitUntil: 'load' })
  await page.waitForTimeout(WARMUP_MS)

  const r = await page.evaluate(() => {
    const c = document.querySelector('canvas')
    const summary = JSON.parse(window.__diag?.dump?.() ?? '{}').summary ?? {}
    return {
      canvas: c ? [c.width, c.height] : null,
      cssWidth: c?.style.width,
      inSync: window.__composer?.inSync ?? null,
      ...summary,
    }
  })
  console.log('smoke result:', r)

  if (errors.length) failures.push(`页面报错：\n  ${errors.join('\n  ')}`)
  if (!r.canvas) failures.push('没有找到 canvas')
  else if (r.canvas[0] !== VIEWPORT.width || r.canvas[1] !== VIEWPORT.height)
    failures.push(`画布尺寸 ${r.canvas.join('x')} ≠ 视口 ${VIEWPORT.width}x${VIEWPORT.height}`)
  if (r.cssWidth !== '100%') failures.push(`canvas.style.width = ${r.cssWidth}，应为 100%`)
  if (r.inSync === false) failures.push('EffectComposer 缓冲与画布尺寸不同步')
  if (!(r.frames > 5)) failures.push(`渲染循环未运行（frames=${r.frames}）`)
  if (r.blackFrames > 0) failures.push(`出现黑帧：${r.blackFrames} / ${r.frames}`)
} finally {
  await browser.close()
  await new Promise((res) => server.httpServer.close(res))
}

if (failures.length) {
  console.error('\n✗ smoke failed\n- ' + failures.join('\n- '))
  process.exit(1)
}
console.log('✓ smoke passed')
