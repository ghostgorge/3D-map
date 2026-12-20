<script setup>
import { onMounted, onUnmounted, ref } from 'vue'
import { TresCanvas } from '@tresjs/core'
import * as THREE from 'three'

import CityScene from '@/components/scene/CityScene.vue'
import TopBar from '@/components/ui/TopBar.vue'
import LeftPanel from '@/components/ui/LeftPanel.vue'
import RightPanel from '@/components/ui/RightPanel.vue'
import IncidentPanel from '@/components/ui/IncidentPanel.vue'
import BottomBar from '@/components/ui/BottomBar.vue'
import DetailCard from '@/components/ui/DetailCard.vue'
import HoverTip from '@/components/ui/HoverTip.vue'
import SceneLabels from '@/components/ui/SceneLabels.vue'
import DiagPanel from '@/components/ui/DiagPanel.vue'
import TunePanel from '@/components/ui/TunePanel.vue'
import AssistantPanel from '@/components/ui/AssistantPanel.vue'
import { useCityStore } from '@/composables/useCityStore.js'
import { useViewportGuard } from '@/composables/useViewportGuard.js'
import { useDiagnostics } from '@/composables/useDiagnostics.js'
import { useIncidents } from '@/composables/useIncidents.js'
import { useAssistant } from '@/composables/useAssistant.js'
import { CITY_PKG, WATER } from '@/data/city.js'

const { state, startFeed, stopFeed } = useCityStore()
const { ui: incidentUi } = useIncidents()
const { ui: assistantUi } = useAssistant()

// 必须在 TresCanvas 外部运行：画布尺寸锁死在 0 时，
// TresCanvas 连插槽都不会挂载，场景内部的补救代码根本没机会执行。
useViewportGuard()

// 黑屏取证。默认关闭，?diag=1 或控制台 __diag.enable() 打开。
useDiagnostics(
  () => window.__tresCtx,
  () => window.__composer?.instance,
)

const loaded = ref(false)
const progress = ref(0)
const stage = ref('初始化三维渲染管线')

const stages = [
  '初始化三维渲染管线',
  `加载${CITY_PKG.name}地理底座`,
  `构建${[...WATER.areas, ...WATER.rivers].map((w) => w.name).filter(Boolean).slice(0, 3).join('、') || '河湖'}水系`,
  '生成全区建筑白模与天际线',
  '接入路网与交通流数据',
  '汇聚安防 · 能源 · 环境图层',
  '渲染完成',
]

let timer = null
onMounted(() => {
  document.querySelector('.boot-screen')?.remove()
  startFeed()
  let i = 0
  timer = setInterval(() => {
    progress.value = Math.min(100, progress.value + 8 + Math.random() * 12)
    i = Math.min(stages.length - 1, Math.floor((progress.value / 100) * stages.length))
    stage.value = stages[i]
    if (progress.value >= 100) {
      clearInterval(timer)
      setTimeout(() => (loaded.value = true), 380)
    }
  }, 190)
})

onUnmounted(() => {
  clearInterval(timer)
  stopFeed()
})

// TresCanvas 渲染配置
const gl = {
  clearColor: '#03080f',
  alpha: false,
  /**
   * 用 EffectComposer 时渲染器的 antialias 必须关掉。
   *
   * 场景是画进 composer 自己的 render target 的，根本不经过默认帧缓冲，
   * 所以这里的 MSAA 缓冲白白分配、从不生效 —— 在 2560×1080 上就是凭空
   * 多占一大块显存带宽，也是驱动层出怪问题的常见来源。
   * 抗锯齿改由 composer 的 multisampling 承担（见 EffectsLayer）。
   */
  antialias: false,
  powerPreference: 'high-performance',
  /**
   * 实测结论：preserveDrawingBuffer 对黑闪无效（黑帧率 1.3% → 1.56%，噪声内），
   * 而它会禁用驱动优化、每帧多一次缓冲拷贝，所以保持关闭。
   */
  toneMapping: THREE.ACESFilmicToneMapping,
  toneMappingExposure: 1.15,
  outputColorSpace: THREE.SRGBColorSpace,
}
</script>

<template>
  <div class="app-shell">
    <div class="scene-layer">
      <TresCanvas v-bind="gl" window-size>
        <CityScene />
      </TresCanvas>
    </div>

    <div class="hud-layer">
      <TopBar />
      <LeftPanel class="side side-left" />
      <div class="hud-center">
        <span />
        <div v-if="state.level === 'city'" class="center-hint">
          左键<em>拖拽</em>旋转 · 滚轮<em>缩放</em> · 右键<em>平移</em> · 点击<em>片区标签或建筑</em>逐级下钻
        </div>
      </div>
      <!-- 处置中心打开时占用右侧栏 -->
      <IncidentPanel v-if="incidentUi.open" class="side side-right" />
      <RightPanel v-else class="side side-right" />
      <BottomBar />
      <DetailCard />
      <AssistantPanel v-if="assistantUi.open" />
    </div>

    <SceneLabels />
    <HoverTip />
    <DiagPanel />
    <TunePanel />

    <div class="scene-loading" :class="{ done: loaded }">
      <div style="text-align: center">
        <div
          style="
            font-size: 30px;
            letter-spacing: 0.3em;
            background: linear-gradient(180deg, #fff, #2ea7ff);
            -webkit-background-clip: text;
            background-clip: text;
            color: transparent;
          "
        >
          {{ CITY_PKG.brand.short }}
        </div>
        <div style="font-size: 11px; letter-spacing: 0.42em; color: #4d8bb0; margin-top: 8px">
          SMART CITY DIGITAL TWIN PLATFORM
        </div>
      </div>
      <div class="bar"><i :style="{ width: progress + '%' }" /></div>
      <p>{{ stage }} · {{ Math.round(progress) }}%</p>
    </div>
  </div>
</template>
