<script setup>
/**
 * 画面实时调节面板（?tune=1 开启）
 *
 * 为什么需要它：开发环境里预览面板无法合成画面，改后期参数没法即时看效果。
 * 于是把调节权交给能看到画面的人 —— 你拖滑块即时生效，调到满意后点「复制配置」，
 * 把数值发回来固化成默认值即可。
 *
 * 直接操作 postprocessing 的 BloomEffect 实例与 renderer.toneMappingExposure，
 * 不重建管线，零卡顿。
 */
import { onMounted, reactive, ref } from 'vue'

const open = ref(false)
const ready = ref(false)

const cfg = reactive({
  intensity: 1.05,
  threshold: 0.16,
  smoothing: 0.32,
  radius: 0.85,
  exposure: 1.2,
})

let bloom = null
let renderer = null

function apply() {
  if (!bloom || !renderer) return
  bloom.intensity = cfg.intensity
  bloom.luminanceMaterial.threshold = cfg.threshold
  bloom.luminanceMaterial.smoothing = cfg.smoothing
  if (bloom.mipmapBlurPass) bloom.mipmapBlurPass.radius = cfg.radius
  renderer.toneMappingExposure = cfg.exposure
}

function grab() {
  const cmp = window.__composer
  if (!cmp?.bloom || !cmp?.renderer) return false
  bloom = cmp.bloom
  renderer = cmp.renderer
  // 用当前实际值初始化滑块
  cfg.intensity = +bloom.intensity.toFixed(2)
  cfg.threshold = +bloom.luminanceMaterial.threshold.toFixed(2)
  cfg.smoothing = +bloom.luminanceMaterial.smoothing.toFixed(2)
  cfg.radius = +(bloom.mipmapBlurPass?.radius ?? 0.85).toFixed(2)
  cfg.exposure = +renderer.toneMappingExposure.toFixed(2)
  ready.value = true
  return true
}

const copied = ref(false)
function copyConfig() {
  const text =
    `// —— 把这些值填回代码即可固化 ——\n` +
    `// CityScene.vue: <EffectsLayer :bloom-intensity="${cfg.intensity}" :luminance-threshold="${cfg.threshold}" />\n` +
    `// EffectsLayer.vue BloomEffect: luminanceSmoothing: ${cfg.smoothing}, mipmapBlurPass.radius: ${cfg.radius}\n` +
    `// App.vue gl: toneMappingExposure: ${cfg.exposure}`
  navigator.clipboard?.writeText(text)?.catch(() => {})
  console.log(text)
  copied.value = true
  setTimeout(() => (copied.value = false), 1500)
}

const PRESETS = {
  柔和霓虹: { intensity: 1.05, threshold: 0.16, smoothing: 0.32, radius: 0.85, exposure: 1.2 },
  浓烈炫光: { intensity: 1.45, threshold: 0.1, smoothing: 0.4, radius: 0.92, exposure: 1.35 },
  克制写实: { intensity: 0.7, threshold: 0.28, smoothing: 0.25, radius: 0.7, exposure: 1.1 },
}
function preset(name) {
  Object.assign(cfg, PRESETS[name])
  apply()
}

onMounted(() => {
  if (!new URLSearchParams(location.search).has('tune')) return
  open.value = true
  const timer = setInterval(() => {
    if (grab()) clearInterval(timer)
  }, 300)
})

const FIELDS = [
  { key: 'intensity', label: '辉光强度', min: 0, max: 2, step: 0.05 },
  { key: 'threshold', label: '辉光阈值', min: 0, max: 0.6, step: 0.01 },
  { key: 'smoothing', label: '阈值柔化', min: 0, max: 0.8, step: 0.01 },
  { key: 'radius', label: '辉光半径', min: 0.3, max: 1, step: 0.01 },
  { key: 'exposure', label: '整体曝光', min: 0.6, max: 2, step: 0.05 },
]
</script>

<template>
  <div v-if="open" class="tune-panel">
    <div class="tune-head">
      画面调节
      <span v-if="!ready" class="waiting">等待场景…</span>
    </div>

    <template v-if="ready">
      <div class="presets">
        <button v-for="(_, name) in PRESETS" :key="name" @click="preset(name)">{{ name }}</button>
      </div>

      <div v-for="f in FIELDS" :key="f.key" class="row">
        <label>{{ f.label }}</label>
        <input
          v-model.number="cfg[f.key]"
          type="range"
          :min="f.min"
          :max="f.max"
          :step="f.step"
          @input="apply"
        />
        <b>{{ cfg[f.key] }}</b>
      </div>

      <button class="copy" @click="copyConfig">{{ copied ? '已复制 ✓' : '复制配置' }}</button>
    </template>
  </div>
</template>

<style scoped>
.tune-panel {
  position: fixed;
  right: 8px;
  top: 88px;
  z-index: 210;
  width: 268px;
  padding: 10px 12px;
  background: rgba(3, 12, 22, 0.94);
  border: 1px solid #00e5ff;
  box-shadow: 0 0 24px rgba(0, 160, 230, 0.3);
  font:
    11px/1.5 'HarmonyOS Sans SC',
    Consolas,
    monospace;
  color: #d8f3ff;
  pointer-events: auto;
}
.tune-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(0, 229, 255, 0.3);
  color: #00e5ff;
  letter-spacing: 0.14em;
}
.waiting {
  font-size: 9px;
  color: #ffd35c;
}
.presets {
  display: flex;
  gap: 5px;
  margin-bottom: 9px;
}
.presets button {
  flex: 1;
  padding: 4px 0;
  background: rgba(0, 120, 190, 0.22);
  border: 1px solid rgba(0, 229, 255, 0.35);
  color: #d8f3ff;
  font: inherit;
  font-size: 10px;
  cursor: pointer;
}
.presets button:hover {
  border-color: #00e5ff;
  color: #fff;
}
.row {
  display: grid;
  grid-template-columns: 58px 1fr 40px;
  align-items: center;
  gap: 7px;
  margin-bottom: 5px;
}
.row label {
  color: #7fa8c0;
}
.row input {
  width: 100%;
  accent-color: #00e5ff;
}
.row b {
  text-align: right;
  font-weight: 400;
  color: #00e5ff;
  font-variant-numeric: tabular-nums;
}
.copy {
  width: 100%;
  margin-top: 8px;
  padding: 6px 0;
  background: rgba(0, 160, 230, 0.28);
  border: 1px solid #00e5ff;
  color: #fff;
  font: inherit;
  letter-spacing: 0.1em;
  cursor: pointer;
}
.copy:hover {
  background: rgba(0, 180, 255, 0.42);
}
</style>
