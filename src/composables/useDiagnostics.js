import { onBeforeUnmount, onMounted, reactive } from 'vue'

/**
 * 黑屏现场取证
 *
 * 前几轮排查的教训：靠现象推理成本太高，每轮只能验证一个假设。
 * 这里改成「黑帧发生的那一刻，自动把所有相关状态快照下来」，
 * 一次就能定位到底是哪一环出问题。
 *
 * 默认关闭（readPixels 是同步 GPU 回读，会打断渲染流水线）。
 * 用 ?diag=1 打开，或在控制台执行 __diag.enable()。
 *
 * 打开后：
 *   · 每 3 帧采样画布中心一小块，判定是否为黑帧
 *   · 黑帧开始/结束各记一条快照（含全部尺寸、相机、GPU 资源计数）
 *   · 监听 webglcontextlost / restored
 *   · 屏幕右下角显示实时面板，直接截图即可
 *   · __diag.dump() 把完整日志复制到剪贴板
 */

const MAX_EVENTS = 60

export const diag = reactive({
  enabled: false,
  dpr: 0,
  vp: '',
  canvasCss: '',
  canvasBacking: '',
  parentBox: '',
  styleWidth: '',
  tresSizes: '',
  composerBuf: '',
  composerInSync: null,
  cameraPos: '',
  fps: 0,
  // GPU 资源，泄漏会一路涨
  geometries: 0,
  textures: 0,
  programs: 0,
  drawCalls: 0,
  triangles: 0,
  // 黑帧统计
  frames: 0,
  blackFrames: 0,
  blackStreaks: 0,
  contextLost: 0,
  contextRestored: 0,
  events: [],
})

function push(type, detail) {
  diag.events.push({ t: new Date().toISOString().slice(11, 23), type, ...detail })
  if (diag.events.length > MAX_EVENTS) diag.events.shift()
}

/** 采集一次完整快照 */
function snapshot(ctx, composer) {
  const r = ctx?.renderer?.instance
  const canvas = r?.domElement
  const cam = ctx?.camera?.activeCamera?.value
  const info = r?.info

  let glLost = null
  try {
    glLost = r?.getContext?.()?.isContextLost?.() ?? null
  } catch {
    glLost = 'n/a'
  }

  return {
    dpr: window.devicePixelRatio,
    vp: `${window.innerWidth}x${window.innerHeight}`,
    canvasCss: canvas ? `${canvas.clientWidth}x${canvas.clientHeight}` : null,
    canvasBacking: canvas ? `${canvas.width}x${canvas.height}` : null,
    parentBox: canvas?.parentElement
      ? `${canvas.parentElement.clientWidth}x${canvas.parentElement.clientHeight}`
      : null,
    styleWidth: canvas?.style?.width ?? null,
    tresSizes: ctx ? `${ctx.sizes.width.value}x${ctx.sizes.height.value}` : null,
    rendererPixelRatio: r?.getPixelRatio?.(),
    composerBuf: composer ? `${composer.inputBuffer.width}x${composer.inputBuffer.height}` : null,
    glLost,
    cameraPos: cam
      ? `${cam.position.x.toFixed(1)},${cam.position.y.toFixed(1)},${cam.position.z.toFixed(1)}`
      : null,
    cameraNearFar: cam ? `${cam.near}/${cam.far}` : null,
    cameraAspect: cam?.aspect?.toFixed?.(3),
    sceneChildren: ctx?.scene?.value?.children?.length,
    geometries: info?.memory?.geometries,
    textures: info?.memory?.textures,
    programs: r?.info?.programs?.length,
    drawCalls: info?.render?.calls,
    triangles: info?.render?.triangles,
    guard: window.__renderGuard
      ? {
          blocked: window.__renderGuard.blockedDegenerateResizes,
          syncs: window.__renderGuard.composerSyncs,
          heals: window.__renderGuard.heals,
        }
      : null,
    viewportGuardKicks: window.__viewportGuard?.kicks ?? null,
  }
}

export function useDiagnostics(getCtx, getComposer) {
  let raf = null
  let frameCount = 0
  let fpsFrames = 0
  let fpsT0 = 0
  let inBlackStreak = false
  let streakStart = 0
  let px = null
  let canvasEl = null
  let sampleCounter = 0

  const onLost = () => {
    diag.contextLost++
    push('CONTEXT-LOST', { note: 'three 会 preventDefault 并尝试恢复' })
  }
  const onRestored = () => {
    diag.contextRestored++
    push('CONTEXT-RESTORED', {})
  }

  function tick(now) {
    raf = requestAnimationFrame(tick)
    if (!diag.enabled) return

    const ctx = getCtx?.()
    const composer = getComposer?.()
    const r = ctx?.renderer?.instance
    const canvas = r?.domElement
    if (!canvas) return

    if (canvasEl !== canvas) {
      canvasEl?.removeEventListener('webglcontextlost', onLost)
      canvasEl?.removeEventListener('webglcontextrestored', onRestored)
      canvasEl = canvas
      canvas.addEventListener('webglcontextlost', onLost)
      canvas.addEventListener('webglcontextrestored', onRestored)
      push('DIAG-START', snapshot(ctx, composer))
    }

    frameCount++
    diag.frames = frameCount

    fpsFrames++
    if (!fpsT0) fpsT0 = now
    if (now - fpsT0 >= 1000) {
      diag.fps = Math.round((fpsFrames * 1000) / (now - fpsT0))
      fpsFrames = 0
      fpsT0 = now
    }

    const info = r.info
    diag.dpr = window.devicePixelRatio
    diag.vp = `${window.innerWidth}x${window.innerHeight}`
    diag.canvasCss = `${canvas.clientWidth}x${canvas.clientHeight}`
    diag.canvasBacking = `${canvas.width}x${canvas.height}`
    diag.parentBox = canvas.parentElement
      ? `${canvas.parentElement.clientWidth}x${canvas.parentElement.clientHeight}`
      : '-'
    diag.styleWidth = canvas.style.width || '(none)'
    diag.tresSizes = ctx ? `${ctx.sizes.width.value}x${ctx.sizes.height.value}` : '-'
    diag.composerBuf = composer
      ? `${composer.inputBuffer.width}x${composer.inputBuffer.height}`
      : '-'
    diag.composerInSync = composer
      ? composer.inputBuffer.width === canvas.width && composer.inputBuffer.height === canvas.height
      : null
    const cam = ctx?.camera?.activeCamera?.value
    diag.cameraPos = cam
      ? `${cam.position.x.toFixed(0)},${cam.position.y.toFixed(0)},${cam.position.z.toFixed(0)}`
      : '-'
    diag.geometries = info.memory.geometries
    diag.textures = info.memory.textures
    diag.programs = r.info.programs?.length ?? 0
    diag.drawCalls = info.render.calls
    diag.triangles = info.render.triangles

  }

  /**
   * 黑帧采样。
   *
   * 必须由渲染函数在**画完之后**调用，不能放在自己的 rAF 里 ——
   * 两个 rAF 回调按注册顺序执行，诊断的那个会跑在 Tres 渲染之前，
   * 加上 preserveDrawingBuffer:false，读到的是尚未绘制的空缓冲，
   * 于是 100% 的采样都会误报为黑（第一版就踩了这个坑）。
   */
  function sampleAfterRender(renderer) {
    if (!diag.enabled) return
    if (sampleCounter++ % 3 !== 0) return

    const canvas = renderer?.domElement
    if (!canvas || canvas.width <= 16 || canvas.height <= 16) return

    const ctx = getCtx?.()
    const composer = getComposer?.()

    try {
      const gl = renderer.getContext()
      if (!px) px = new Uint8Array(8 * 8 * 4)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.readPixels(
        Math.floor(canvas.width / 2) - 4,
        Math.floor(canvas.height / 2) - 4,
        8,
        8,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        px,
      )
      let sum = 0
      for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2]

      const isBlack = sum < 40
      if (isBlack) diag.blackFrames++

      if (isBlack && !inBlackStreak) {
        inBlackStreak = true
        streakStart = frameCount
        diag.blackStreaks++
        push('BLACK-START', { sum, ...snapshot(ctx, composer) })
      } else if (!isBlack && inBlackStreak) {
        inBlackStreak = false
        push('BLACK-END', { frames: frameCount - streakStart, sum })
      }
    } catch (e) {
      // 上下文丢失时 readPixels 会抛异常，这本身就是信息
      if (!inBlackStreak) {
        inBlackStreak = true
        diag.blackStreaks++
        push('READPIXELS-FAILED', { err: String(e).slice(0, 80), ...snapshot(ctx, composer) })
      }
    }
  }

  onMounted(() => {
    if (new URLSearchParams(location.search).has('diag')) diag.enabled = true

    window.__diag = {
      enable() {
        diag.enabled = true
        return 'diagnostics ON'
      },
      disable() {
        diag.enabled = false
        return 'diagnostics OFF'
      },
      get state() {
        return snapshot(getCtx?.(), getComposer?.())
      },
      /**
       * 自动 A/B 对照：分别在「后期开启」「后期关闭」下统计黑帧率。
       * 用来确认黑闪是否由 EffectComposer 引起。
       * 用法：await __diag.abTest()   （默认每段 20 秒）
       */
      async abTest(secondsPerPhase = 20) {
        if (!window.__composer?.setPostFx) return '需要先让场景挂载完成'
        diag.enabled = true
        const read = () => ({ f: diag.frames, b: diag.blackFrames, s: diag.blackStreaks })
        const wait = (s) => new Promise((r) => setTimeout(r, s * 1000))
        const rate = (x, y) =>
          (((y.b - x.b) / Math.max(1, (y.f - x.f) / 3)) * 100).toFixed(2) + '%'

        window.__composer.setPostFx(true)
        await wait(1)
        const a0 = read()
        await wait(secondsPerPhase)
        const a1 = read()

        window.__composer.setPostFx(false)
        await wait(1)
        const b0 = read()
        await wait(secondsPerPhase)
        const b1 = read()
        window.__composer.setPostFx(true)

        const A = { frames: a1.f - a0.f, black: a1.b - a0.b, blackRate: rate(a0, a1) }
        const B = { frames: b1.f - b0.f, black: b1.b - b0.b, blackRate: rate(b0, b1) }
        const enough = A.frames > 600 && B.frames > 600
        const result = {
          后期开启: A,
          后期关闭: B,
          样本是否充足: enough,
          结论: !enough
            ? '样本不足，请让窗口保持在前台再跑一次'
            : A.black > 0 && B.black === 0
              ? '黑闪由 EffectComposer 引起'
              : A.black === 0 && B.black === 0
                ? '本轮未捕获到黑闪'
                : '黑闪与 EffectComposer 无关，另有原因',
        }
        console.table({ 后期开启: A, 后期关闭: B })
        return result
      },
      dump() {
        const text = JSON.stringify(
          {
            summary: {
              frames: diag.frames,
              blackFrames: diag.blackFrames,
              blackStreaks: diag.blackStreaks,
              contextLost: diag.contextLost,
              contextRestored: diag.contextRestored,
              fps: diag.fps,
            },
            now: snapshot(getCtx?.(), getComposer?.()),
            events: diag.events,
          },
          null,
          1,
        )
        // writeText 返回 Promise，被拒绝时 try/catch 抓不到，
        // 必须挂 .catch()，否则窗口未聚焦时会刷一片 unhandled rejection。
        try {
          navigator.clipboard?.writeText(text)?.catch(() => {})
        } catch {
          /* 剪贴板不可用就只返回文本 */
        }
        return text
      },
    }

    // 渲染函数通过它在画完之后采样
    window.__diagSample = sampleAfterRender

    raf = requestAnimationFrame(tick)
  })

  onBeforeUnmount(() => {
    cancelAnimationFrame(raf)
    delete window.__diagSample
    canvasEl?.removeEventListener('webglcontextlost', onLost)
    canvasEl?.removeEventListener('webglcontextrestored', onRestored)
    delete window.__diag
  })

  return diag
}
