import { computed, reactive } from 'vue'

/**
 * 启动进度：按真实阶段推进，不再是定时器 + 随机数。
 *
 * 各阶段由实际发生的地方调用 markBoot(id) 上报：
 *   app      App.vue 挂载
 *   renderer CityScene 挂载 —— TresCanvas 只在渲染器就绪、画布有尺寸后才挂载插槽
 *   scene    场景图层同步构建完成（建筑实例、路网、水系…）
 *   shaders  renderer.compileAsync 预编译完成，首帧不再卡在着色器编译上
 *   frame    第一帧画完
 *
 * 高德 GIS 是异步增强，不计入进度、不阻塞进入（未配 Key 时也不该等它）。
 */
export const BOOT_STAGES = [
  { id: 'app', label: '初始化三维渲染管线', weight: 10 },
  { id: 'renderer', label: '创建 WebGL 渲染器', weight: 15 },
  { id: 'scene', label: '构建东昌府区城市底座', weight: 35 },
  { id: 'shaders', label: '编译着色器', weight: 30 },
  { id: 'frame', label: '渲染首帧', weight: 10 },
]

const done = reactive(Object.fromEntries(BOOT_STAGES.map((s) => [s.id, false])))
const timings = {}
const t0 = typeof performance !== 'undefined' ? performance.now() : 0

export function markBoot(id) {
  if (!(id in done) || done[id]) return
  done[id] = true
  timings[id] = Math.round(performance.now() - t0)
  if (BOOT_STAGES.every((s) => done[s.id])) {
    // 控制台留一份各阶段耗时，便于定位慢在哪
    console.info('[boot] 各阶段完成时刻 (ms):', { ...timings })
  }
}

export const bootProgress = computed(() =>
  BOOT_STAGES.reduce((sum, s) => sum + (done[s.id] ? s.weight : 0), 0),
)

/** 当前正在进行的阶段（第一个未完成的） */
export const bootStage = computed(() => BOOT_STAGES.find((s) => !done[s.id])?.label ?? '渲染完成')

export const bootDone = computed(() => BOOT_STAGES.every((s) => done[s.id]))

export function bootTimings() {
  return { ...timings }
}
