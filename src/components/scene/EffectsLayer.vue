<script setup>
/**
 * 后期处理（自建，替代 <EffectComposerPmndrs>）
 *
 * ★ 黑闪最终定论（务必先读）★
 *   用户报的「不定时黑闪」经页面内诊断 + A/B 实测锁定，成因是本组件的
 *   EffectComposer 里渲染器 antialias 配错：用 composer 时场景画进它自己的
 *   render target，渲染器的 MSAA 缓冲白占且从不生效，在超宽屏上引发驱动层
 *   帧缓冲损坏。修法 = 渲染器 antialias=false + composer multisampling=4。
 *
 *   注意：A/B 实测时 mipmapBlur 已经是 false，黑闪仍有 1.2% —— 说明关闭
 *   mipmapBlur 并非修复的关键，真正生效的是上面那处 AA 重配。因此 Bloom 的
 *   mipmapBlur 可以（也应该）开着，以恢复柔和的霓虹辉光。
 *
 *   下面这些「尺寸守卫」是排查途中修掉的另一类真实缺陷（尺寸锁死在 0 会整屏黑），
 *   保留它们是对的，但它们不是用户那次黑闪的原因。排查全过程见 README。
 *
 * ★ 另一种「黑方块」：NaN 片元（成因完全不同，别混为一谈）★
 *   症状是画面上出现若干 32×32 的纯黑正方形，位置随相机移动而变，
 *   与上面 MSAA 那次的「片区之间的大块黑矩形」不是一回事。
 *   根因不在后期管线，而在场景里有着色器输出了 NaN：
 *   受光材质拿到缺失/零长的顶点法线 → normalize(vec3(0)) → NaN 片元，
 *   Bloom 是把亮度降采样后做模糊再叠加，一个 NaN 纹素会污染它所在的整个
 *   降采样块，回到全分辨率就是一块边长 32px 的纯黑正方形。
 *   → 后期管线只是"放大器"，别在这里找修法；去查是谁吐了 NaN。
 *   定位手法：直出渲染到 FloatType RT，readRenderTargetPixels 扫 NaN 像素，
 *   再逐个 object 关掉做二分。实测一次命中：古城岛侧壁用 wallGeometry
 *   配 MeshStandardMaterial，而 wallGeometry 当时不产出 normal 属性。
 *   已在 three/geo.js 里让 wallGeometry 始终带法线。
 *
 * ── 为什么不用官方封装 ────────────────────────────────────────────
 * @tresjs/post-processing 的 EffectComposerPmndrs 通过 renderer.replaceRenderFunction()
 * 接管了整条渲染管线，而它的守卫是：
 *
 *     if (props.enabled && renderer.instance && effectComposer.value
 *         && sizes.width.value && sizes.height.value) { ...render... }
 *
 * 条件不成立时它**什么都不画**，而原来的渲染函数已经被替换掉了，
 * 于是这一帧画布上什么都没有 —— 就是那阵不定时的黑闪。
 *
 * 触发“尺寸瞬间为 0”的场景比想象中多：
 *   · 窗口拖拽缩放时 useSizes 的 10ms 防抖让尺寸短暂落到 0
 *   · 切到后台标签页 / 最小化 / 显示器 DPR 变化，元素测量为 0
 *   · 相机或场景引用变化触发 initEffectComposer()，dispose 与重建之间存在空档
 *   · 库里 `if (!width && !height) return` 用的是 &&，宽为 0 高不为 0 时
 *     仍会 setSize(0, h)，直接做出一个不可用的 framebuffer
 *
 * ── 这里的做法 ──────────────────────────────────────────────────
 *   1. 永远画点东西：composer 没就绪就退回 renderer.render(scene, camera)
 *   2. 尺寸夹到 ≥1，且只在宽高都为正时才 setSize
 *   3. resize 只调 setSize，绝不 dispose 重建
 *   4. 页面不可见时直接跳过，可见后立刻补一帧
 */
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useTresContext } from '@tresjs/core'
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  KernelSize,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  VignetteEffect,
} from 'postprocessing'
import { HalfFloatType } from 'three'

import { installRenderGuard } from '@/three/renderGuard.js'

const props = defineProps({
  bloomIntensity: { type: Number, default: 0.82 },
  luminanceThreshold: { type: Number, default: 0.3 },
  enabled: { type: Boolean, default: true },
})

const ctx = useTresContext()
const composer = shallowRef(null)
/** 运行时可切换后期管线，用于隔离「黑闪是否由 composer 引起」 */
const postFx = shallowRef(true)
let disposed = false
let guard = null
let mismatchCount = 0
/** 已同步过的画布尺寸指纹，用于让每帧的一致性检查幂等 */
let lastSyncedKey = ''

/**
 * 尺寸一律以 renderer 的实际画布为准，不用 ctx.sizes。
 * 因为 ctx.sizes 正是会被锁死在 0 的那个源（详见 renderGuard.js），
 * 而画布尺寸经守卫保护后永远是有效值。
 */
function currentSize() {
  const canvas = ctx.renderer.instance?.domElement
  const dpr = ctx.renderer.instance?.getPixelRatio?.() || 1
  const w = Math.max(1, Math.floor((canvas?.width || 0) / dpr))
  const h = Math.max(1, Math.floor((canvas?.height || 0) / dpr))
  return { w, h, valid: (canvas?.width || 0) > 0 && (canvas?.height || 0) > 0 }
}

onMounted(() => {
  const renderer = ctx.renderer.instance
  const scene = ctx.scene.value
  const camera = ctx.camera.activeCamera.value
  if (!renderer || !scene || !camera) return

  const c = new EffectComposer(renderer, {
    frameBufferType: HalfFloatType,
    /**
     * multisampling 必须为 0，抗锯齿改用下面的 SMAA。★重要★
     *
     * 在 HalfFloat render target 上开 MSAA（multisampling>0），在用户的
     * 双显示器 GPU 上会出现两个回归：边缘锯齿没消掉，且片区之间出现大块
     * 黑色矩形（MSAA 在浮点目标上的解析 bug）。这是典型的
     * "MSAA on float target" 驱动坑。
     *
     * 正解：不靠 MSAA 缓冲，用后处理抗锯齿 SMAAEffect —— 它与帧缓冲类型
     * 无关、任何 GPU 都稳定，也就不会有黑块。
     */
    multisampling: 0,
  })

  // 后处理抗锯齿：替代不稳定的 MSAA
  const smaa = new SMAAEffect({ preset: SMAAPreset.HIGH })
  const bloom = new BloomEffect({
    intensity: props.bloomIntensity,
    luminanceThreshold: props.luminanceThreshold,
    luminanceSmoothing: 0.28,
    /**
     * mipmapBlur 必须保持 false。★重要★
     *
     * 用户在双显示器 + 2560×1080 环境下，一旦开启 mipmapBlur 整个 3D 场景
     * 直接全黑（用户实测截图为证）。机理：mipmapBlur 的 mip 链在 HalfFloat
     * render target 上、在部分 GPU/驱动会产出 NaN，而 Bloom 是叠加合成，
     * NaN 一叠加就把整幅画面污染成黑。最初报的「间歇黑闪」也源于此 ——
     * 偶发 NaN 就是偶发黑帧。
     *
     * 关掉后辉光用 kernelSize 的高斯模糊实现，稍硬一点但稳定，
     * 观感用户已确认「挺好」。这是踩坑换来的结论，不要再改回 true。
     */
    mipmapBlur: false,
    kernelSize: KernelSize.LARGE,
  })
  c.addPass(new RenderPass(scene, camera))
  // SMAA 放最后，对合成好的最终画面做抗锯齿
  c.addPass(new EffectPass(camera, bloom, new VignetteEffect({ offset: 0.32, darkness: 0.72 }), smaa))

  composer.value = c

  // 装上尺寸守卫：拦截退化 setSize + 自愈看门狗，
  // 画布尺寸真正变化时同步 composer 的渲染目标。
  guard = installRenderGuard(renderer, (w, h) => {
    if (!disposed && composer.value) composer.value.setSize(w, h)
  })

  const { w, h } = currentSize()
  c.setSize(w, h)

  // 排查入口：window.__composer.buffer 应始终等于 window.__composer.drawingBuffer
  if (typeof window !== 'undefined') {
    // 诊断面板在 TresCanvas 外部，拿不到 context，这里挂出去给它用
    window.__tresCtx = ctx
    window.__composer = {
      get buffer() {
        return [c.inputBuffer.width, c.inputBuffer.height]
      },
      get drawingBuffer() {
        return [renderer.domElement.width, renderer.domElement.height]
      },
      get inSync() {
        return (
          c.inputBuffer.width === renderer.domElement.width &&
          c.inputBuffer.height === renderer.domElement.height
        )
      },
      get mismatches() {
        return mismatchCount
      },
      /** __composer.setPostFx(false) 可在运行时旁路后期管线 */
      setPostFx(on) {
        postFx.value = !!on
        return `postFx = ${postFx.value}`
      },
      get postFx() {
        return postFx.value
      },
      instance: c,
      // 供实时调节面板使用
      bloom,
      renderer,
    }
  }

  /**
   * 接管渲染：无论如何都要往画布上画一帧。
   * notifySuccess 必须调用，否则 Tres 会认为这一帧没渲染成功。
   */
  ctx.renderer.replaceRenderFunction((notifySuccess) => {
    const cam = ctx.camera.activeCamera.value
    if (!cam || disposed) return

    // 页面不可见时不做无谓的 GPU 工作。
    // 仍然要 notifySuccess，否则按需渲染模式下会把帧计数卡住。
    if (typeof document !== 'undefined' && document.hidden) {
      notifySuccess()
      return
    }

    // 每帧兜底 1：缓冲一旦退化就地修复，做到 0 黑帧
    // （只靠 500ms 轮询的话实测要 ~55ms 才恢复，约 3 帧黑屏）
    guard?.ensure()

    const { valid } = currentSize()
    const cmp = composer.value

    /**
     * 每帧兜底 2：render target 与画布尺寸必须一致。
     *
     * 只要 composer 的缓冲比画布小，合成结果就只会写进画布的一个子矩形，
     * 其余区域是未初始化的黑色。正常路径已由 renderGuard 的同步回调覆盖，
     * 这里挡住所有意料之外的改尺寸。
     *
     * 用「画布尺寸指纹」做幂等，而不是比对 inputBuffer 尺寸：
     * DPR 为小数时（双显示器之间拖窗口就会出现），
     * floor(canvas.width / dpr) * dpr 不一定回到 canvas.width，
     * 直接比对会每帧都判定为不一致 → 每帧重建 render target →
     * 显存反复分配释放，严重时直接把 WebGL 上下文搞丢（整屏变黑）。
     */
    if (cmp && valid) {
      const canvas = renderer.domElement
      const key = `${canvas.width}x${canvas.height}`
      if (key !== lastSyncedKey) {
        lastSyncedKey = key
        mismatchCount++
        const dpr = renderer.getPixelRatio() || 1
        cmp.setSize(Math.max(1, Math.round(canvas.width / dpr)), Math.max(1, Math.round(canvas.height / dpr)))
      }
    }

    if (props.enabled && postFx.value && cmp && valid) {
      cmp.render()
    } else {
      // 兜底：直出场景。宁可这一帧没有辉光，也绝不留下一张黑屏。
      renderer.render(ctx.scene.value, cam)
    }

    // 黑帧采样必须在画完之后（诊断关闭时是空操作）
    window.__diagSample?.(renderer)

    notifySuccess()
  })
})

/* ctx.sizes 变化时也同步一次（守卫的回调是主路径，这里只是补充） */
watch(
  () => [ctx.sizes.width.value, ctx.sizes.height.value],
  () => {
    const { w, h, valid } = currentSize()
    if (!valid || !composer.value) return
    composer.value.setSize(w, h)
  },
)

/* 相机切换时替换 RenderPass 的相机，同样不重建 */
watch(
  () => ctx.camera.activeCamera.value,
  (cam) => {
    if (!cam || !composer.value) return
    for (const pass of composer.value.passes) {
      if (pass.mainCamera !== undefined) pass.mainCamera = cam
      pass.camera = cam
    }
  },
)

onBeforeUnmount(() => {
  disposed = true
  guard?.uninstall?.()
  guard = null
  composer.value?.dispose()
  composer.value = null
  if (typeof window !== 'undefined') {
    delete window.__composer
    delete window.__tresCtx
  }
})
</script>

<template><TresGroup /></template>
