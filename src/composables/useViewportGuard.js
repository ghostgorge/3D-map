import { onBeforeUnmount, onMounted } from 'vue'

/**
 * 视口守卫（必须运行在 TresCanvas **外部**）
 *
 * ── 为什么不能放进场景里 ────────────────────────────────────────
 * TresJS 的 renderer 管理器里有这么一段：
 *
 *     if (!hasTriggeredReady && renderer.domElement.width && renderer.domElement.height) {
 *       hasTriggeredReady = true
 *       nextTick(() => readyEventHook.trigger(renderer))
 *     }
 *
 * 也就是说：画布尺寸为 0 → ready 事件永远不触发 → 渲染循环不启动 →
 * TresCanvas 的默认插槽（也就是整个 CityScene）根本不会挂载。
 * 于是任何写在场景内部的补救措施都不会被执行 —— 死锁。
 *
 * ── 尺寸为什么会锁死在 0 ───────────────────────────────────────
 * useSizes 在 windowSize 模式下用 VueUse 的 useWindowSize()，
 * 它只在 window 的 resize 事件里重新读取 innerWidth/innerHeight。
 * 若页面在尺寸尚未确定时挂载（后台标签页、最小化后恢复、bfcache 返回、
 * 切换显示器/虚拟桌面），innerWidth 之后会**静默**变成正常值而不派发 resize，
 * 这个值就被永久锁死在 0，画布随之被 setSize(0,0) 清成 0×0 —— 黑屏。
 *
 * 实测：innerWidth=1280 而 canvas 为 0×0；手动派发一次 resize 立刻恢复 1280×720。
 *
 * ── 对策 ───────────────────────────────────────────────────────
 * 在 Vue 层之外盯着画布：一旦发现"真实 CSS 尺寸正常、但 backing store 为 0"，
 * 就补派一次 resize 事件。这正是浏览器本该做而没做的那件事，
 * VueUse 收到后重新读数，TresJS 随即用正确尺寸 setSize，一切自然恢复。
 */
export function useViewportGuard(options = {}) {
  const { selector = 'canvas', interval = 400 } = options

  const stats = { kicks: 0, lastKick: null, lastReason: null }
  let timer = null
  let lastKickAt = 0

  function kick(reason) {
    const now = performance.now()
    // 限流：连续踢没有意义，浏览器合成一帧也需要时间
    if (now - lastKickAt < 250) return
    lastKickAt = now
    stats.kicks++
    stats.lastKick = new Date().toISOString()
    stats.lastReason = reason
    window.dispatchEvent(new Event('resize'))
  }

  function check() {
    const canvas = document.querySelector(selector)

    // 画布还没建出来：可能正是尺寸为 0 导致 TresCanvas 卡在未就绪状态
    if (!canvas) {
      if (window.innerWidth > 0 && window.innerHeight > 0) kick('no-canvas')
      return
    }

    const cssW = canvas.clientWidth || canvas.parentElement?.clientWidth || window.innerWidth
    const cssH = canvas.clientHeight || canvas.parentElement?.clientHeight || window.innerHeight

    // 布局本身还没尺寸，那就不是我们能修的问题
    if (cssW < 1 || cssH < 1) return

    // 关键判据：布局有尺寸，但渲染缓冲是空的
    if (canvas.width < 1 || canvas.height < 1) {
      kick('zero-backing-store')
    }
  }

  const onVisible = () => {
    if (document.visibilityState === 'visible') kick('visibilitychange')
  }
  const onPageShow = () => kick('pageshow')

  onMounted(() => {
    check()
    timer = setInterval(check, interval)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', onPageShow)
    window.__viewportGuard = stats // 控制台排查用
  })

  onBeforeUnmount(() => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('pageshow', onPageShow)
    delete window.__viewportGuard
  })

  return stats
}
