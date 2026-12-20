<script setup>
/**
 * 底栏：层级面包屑 + 层级切换 + 视图工具
 */
import { useCityStore } from '@/composables/useCityStore.js'
import { useGisCity } from '@/gis/useGisCity.js'
import { useIncidents } from '@/composables/useIncidents.js'
import { useAssistant } from '@/composables/useAssistant.js'

const { state, breadcrumb, backToCity, back, viewWholeDistrict } = useCityStore()
const { gis } = useGisCity()
const { ui: inc, counts, openPanel, closePanel } = useIncidents()
const { ui: ai, openPanel: openAi, closePanel: closeAi } = useAssistant()

const LEVELS = [
  { id: 'city', label: 'L1 全域总览' },
  { id: 'district', label: 'L2 片区详情' },
  { id: 'entity', label: 'L3 单体详情' },
]

function gotoLevel(id) {
  if (id === 'city') backToCity()
  else if (id === 'district' && state.level === 'entity') back()
}
</script>

<template>
  <footer class="bottombar">
    <nav class="crumbs">
      <template v-for="(c, i) in breadcrumb" :key="i">
        <span v-if="i > 0" class="sep">/</span>
        <button v-if="c.action" @click="c.action()">{{ c.label }}</button>
        <span v-else class="cur">{{ c.label }}</span>
      </template>
    </nav>

    <div class="level-tabs" style="margin-left: 24px">
      <button
        v-for="l in LEVELS"
        :key="l.id"
        :class="{ on: state.level === l.id }"
        :disabled="l.id === 'district' && !state.activeDistrict"
        @click="gotoLevel(l.id)"
      >
        {{ l.label }}
      </button>
    </div>

    <div class="bottom-tools">
      <button class="tool-btn" :class="{ on: ai.open }" title="AI 城市助手" data-testid="assistant-toggle" @click="ai.open ? closeAi() : openAi()">
        ✦ AI 助手
      </button>
      <button
        class="tool-btn"
        :class="{ on: inc.open }"
        title="事件处置中心"
        @click="inc.open ? closePanel() : openPanel('active')"
      >
        ⚠ 事件处置 {{ counts.active }}<template v-if="counts.overdue"> · 超时 {{ counts.overdue }}</template>
      </button>
      <button
        v-if="gis.status === 'ready'"
        class="tool-btn"
        :class="{ on: state.level === 'gis' }"
        title="拉到能看见完整行政区界的高度"
        @click="viewWholeDistrict()"
      >
        ⬢ GIS 全域
      </button>
      <button class="tool-btn" :class="{ on: state.autoRotate }" @click="state.autoRotate = !state.autoRotate">
        ⟳ 自动巡航
      </button>
      <button class="tool-btn" @click="backToCity()">⌂ 复位视角</button>
    </div>
  </footer>
</template>
