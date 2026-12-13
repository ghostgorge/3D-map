<script setup>
/**
 * 场景总装
 * 相机 / 灯光 / 雾 / 星空 + 按功能模块分层挂载的图层组件 + 后期辉光。
 * 图层的显隐直接由 store.layers 驱动，实现“分模块、分层级”的显示控制。
 */
import { onMounted } from 'vue'
import { useLoop, useTresContext } from '@tresjs/core'
import * as THREE from 'three'

import EffectsLayer from './EffectsLayer.vue'
import LayerSlot from './LayerSlot.vue'

import CameraRig from './CameraRig.vue'
import PickingController from './PickingController.vue'
import DistrictAnchors from './DistrictAnchors.vue'
import GroundLayer from './GroundLayer.vue'
import WaterLayer from './WaterLayer.vue'
import RoadLayer from './RoadLayer.vue'
import TrafficLayer from './TrafficLayer.vue'
import BuildingLayer from './BuildingLayer.vue'
import AncientCityLayer from './AncientCityLayer.vue'
import LandmarkLayer from './LandmarkLayer.vue'
import SecurityLayer from './SecurityLayer.vue'
import EnergyLayer from './EnergyLayer.vue'
import EnvLayer from './EnvLayer.vue'
import NetworkLayer from './NetworkLayer.vue'
import StarField from './StarField.vue'
import GisLayer from './GisLayer.vue'
import UndergroundLayer from './UndergroundLayer.vue'
import PopulationLayer from './PopulationLayer.vue'
import TrafficODLayer from './TrafficODLayer.vue'
import EnergyHeatLayer from './EnergyHeatLayer.vue'

import { useCityStore } from '@/composables/useCityStore.js'
import { useGisCity } from '@/gis/useGisCity.js'
import { markBoot } from '@/composables/useBoot.js'

const { state } = useCityStore()
const { initGis } = useGisCity()
const ctx = useTresContext()

// 本组件能挂载，说明 TresCanvas 已拿到有尺寸的画布并创建好渲染器
markBoot('renderer')

onMounted(async () => {
  const scene = ctx.scene.value
  // 远景压暗，强化“城市漂浮在暗夜里”的观感
  scene.fog = new THREE.FogExp2('#03080f', 0.0034)

  // 子组件（各图层）的 setup 先于父组件 mounted 执行完，此时场景已同步构建完成
  markBoot('scene')

  // 高德 GIS 异步接入；失败或未配置 Key 时自动回退，不阻塞渲染
  initGis()

  // 预编译着色器：支持 KHR_parallel_shader_compile 的驱动会在后台并行编译，
  // 避免第一帧卡在同步编译上。失败不影响运行（首帧时照常同步编译）。
  try {
    const renderer = ctx.renderer.instance
    const camera = ctx.camera.activeCamera.value
    // 没有该扩展时 compileAsync 也只是同步编译，白多一条警告，直接跳过
    const parallel = renderer?.extensions?.has?.('KHR_parallel_shader_compile')
    if (parallel && renderer.compileAsync && camera) await renderer.compileAsync(scene, camera)
  } catch (err) {
    console.warn('[boot] 着色器预编译失败，回退到首帧编译', err)
  }
  markBoot('shaders')
})

// 第二帧开始前，第一帧一定已经画完
let frames = 0
const { onBeforeRender } = useLoop()
onBeforeRender(() => {
  if (frames > 1) return
  if (++frames === 2) markBoot('frame')
})
</script>

<template>
  <TresPerspectiveCamera :position="[0, 118, 168]" :fov="42" :near="0.5" :far="4000" />
  <CameraRig />
  <PickingController />
  <DistrictAnchors />

  <!-- 灯光：整体偏冷，配一盏暖色补光突出古城 -->
  <TresAmbientLight :intensity="1.05" color="#2f6d9c" />
  <TresHemisphereLight :args="['#1d5f8f', '#040d16', 1.1]" />
  <TresDirectionalLight :position="[70, 130, 90]" :intensity="1.35" color="#8fdcff" />
  <TresDirectionalLight :position="[-90, 70, -70]" :intensity="0.55" color="#2a6fae" />
  <TresPointLight :position="[0, 22, 0]" :intensity="480" :distance="110" color="#ffb454" />
  <TresPointLight :position="[64, 30, -8]" :intensity="360" :distance="140" color="#00b4ff" />

  <StarField />

  <!-- ============ 基础底座 ============ -->
  <GroundLayer />
  <GisLayer />
  <LayerSlot :on="state.layers.terrain"><WaterLayer /></LayerSlot>
  <LayerSlot :on="state.layers.terrain"><AncientCityLayer /></LayerSlot>
  <LayerSlot :on="state.layers.roads"><RoadLayer /></LayerSlot>

  <!-- ============ 城市运行 ============ -->
  <LayerSlot :on="state.layers.buildings"><BuildingLayer /></LayerSlot>
  <LayerSlot :on="state.layers.traffic"><TrafficLayer /></LayerSlot>
  <LandmarkLayer />
  <LayerSlot :on="state.layers.security"><SecurityLayer /></LayerSlot>
  <LayerSlot :on="state.layers.energy"><EnergyLayer /></LayerSlot>
  <LayerSlot :on="state.layers.environment"><EnvLayer /></LayerSlot>
  <LayerSlot :on="state.layers.network"><NetworkLayer /></LayerSlot>

  <!-- ============ 专题分析 ============ -->
  <LayerSlot :on="state.layers.underground"><UndergroundLayer /></LayerSlot>
  <LayerSlot :on="state.layers.energyHeat"><EnergyHeatLayer /></LayerSlot>
  <LayerSlot :on="state.layers.population"><PopulationLayer /></LayerSlot>
  <LayerSlot :on="state.layers.trafficOD"><TrafficODLayer /></LayerSlot>

  <!-- ============ 后期（自建管线，见组件内注释：修复黑闪） ============ -->
  <EffectsLayer :bloom-intensity="0.82" :luminance-threshold="0.3" />
</template>
