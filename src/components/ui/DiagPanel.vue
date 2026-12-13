<script setup>
/**
 * 诊断浮层（?diag=1 开启）
 *
 * 目的很实际：黑屏发生时，直接截这个面板就能把现场交给我，
 * 不用再来回问「那个值现在是多少」。
 * 关键判读：黑帧发生时看 CTX-LOST / inSync / 各尺寸是否一致 / GPU 计数是否在涨。
 */
import { computed } from 'vue'
import { diag } from '@/composables/useDiagnostics.js'

const rows = computed(() => [
  ['FPS', diag.fps, diag.fps > 0 && diag.fps < 20 ? 'bad' : ''],
  ['黑帧 / 总帧', `${diag.blackFrames} / ${diag.frames}`, diag.blackFrames ? 'bad' : 'ok'],
  ['黑屏次数', diag.blackStreaks, diag.blackStreaks ? 'bad' : 'ok'],
  [
    'CTX 丢失 / 恢复',
    `${diag.contextLost} / ${diag.contextRestored}`,
    diag.contextLost ? 'bad' : 'ok',
  ],
  ['视口 innerWH', diag.vp, ''],
  ['画布 CSS', diag.canvasCss, ''],
  ['画布 backing', diag.canvasBacking, ''],
  ['父容器', diag.parentBox, diag.parentBox === diag.canvasCss ? 'ok' : 'bad'],
  ['style.width', diag.styleWidth, diag.styleWidth === '100%' ? 'ok' : 'bad'],
  ['Tres sizes', diag.tresSizes, diag.tresSizes === diag.canvasCss ? 'ok' : 'bad'],
  ['composer 缓冲', diag.composerBuf, diag.composerInSync ? 'ok' : 'bad'],
  ['DPR', diag.dpr, diag.dpr === 1 ? '' : 'warn'],
  ['相机位置', diag.cameraPos, ''],
  ['几何 / 纹理', `${diag.geometries} / ${diag.textures}`, ''],
  ['着色器程序', diag.programs, diag.programs > 200 ? 'bad' : ''],
  ['draw calls', diag.drawCalls, ''],
])

const lastEvents = computed(() => diag.events.slice(-6).reverse())

function copyAll() {
  const text = window.__diag?.dump?.()
  if (text) console.log(text)
}
</script>

<template>
  <div v-if="diag.enabled" class="diag-panel">
    <div class="diag-head">
      渲染诊断
      <button @click="copyAll">复制全部</button>
    </div>
    <table>
      <tr v-for="r in rows" :key="r[0]" :class="r[2]">
        <td>{{ r[0] }}</td>
        <td>{{ r[1] }}</td>
      </tr>
    </table>
    <div v-if="lastEvents.length" class="diag-events">
      <div
        v-for="(e, i) in lastEvents"
        :key="i"
        :class="{ bad: e.type.includes('BLACK') || e.type.includes('LOST') }"
      >
        {{ e.t }} {{ e.type }}
        <span v-if="e.canvasBacking"
          >canvas={{ e.canvasBacking }} composer={{ e.composerBuf }} glLost={{ e.glLost }}</span
        >
      </div>
    </div>
  </div>
</template>

<style scoped>
.diag-panel {
  position: fixed;
  right: 8px;
  bottom: 60px;
  z-index: 200;
  width: 300px;
  padding: 8px 10px;
  background: rgba(0, 0, 0, 0.88);
  border: 1px solid #00e5ff;
  font:
    11px/1.5 Consolas,
    monospace;
  color: #d8f3ff;
  pointer-events: auto;
}
.diag-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  padding-bottom: 5px;
  border-bottom: 1px solid rgba(0, 229, 255, 0.3);
  color: #00e5ff;
  letter-spacing: 0.1em;
}
.diag-head button {
  background: rgba(0, 229, 255, 0.15);
  border: 1px solid rgba(0, 229, 255, 0.5);
  color: #00e5ff;
  font: inherit;
  cursor: pointer;
  padding: 1px 7px;
}
table {
  width: 100%;
  border-collapse: collapse;
}
td {
  padding: 1px 0;
}
td:last-child {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
tr.ok td:last-child {
  color: #39f0c3;
}
tr.bad td:last-child {
  color: #ff5c7a;
  font-weight: 700;
}
tr.warn td:last-child {
  color: #ffd35c;
}
.diag-events {
  margin-top: 7px;
  padding-top: 6px;
  border-top: 1px solid rgba(0, 229, 255, 0.3);
  font-size: 9.5px;
  color: #7fa8c0;
  max-height: 110px;
  overflow: hidden;
}
.diag-events .bad {
  color: #ff5c7a;
}
.diag-events span {
  display: block;
  opacity: 0.75;
}
</style>
