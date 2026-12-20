<script setup>
/**
 * 场景总装
 * 相机 / 灯光 / 雾 / 星空 + 按功能模块分层挂载的图层组件 + 后期辉光。
 * 图层的显隐直接由 store.layers 驱动，实现“分模块、分层级”的显示控制。
 */
import { onMounted } from 'vue'
import { useTresContext } from '@tresjs/core'
import * as THREE from 'three'

import EffectsLayer from './EffectsLayer.vue'

import CameraRig from './CameraRig.vue'
import PickingController from './PickingController.vue'
import DistrictAnchors from './DistrictAnchors.vue'
import GroundLayer from './GroundLayer.vue'
import WaterLayer from './WaterLayer.vue'
import RoadLayer from './RoadLayer.vue'
import TrafficLayer from './TrafficLayer.vue'
import BuildingLayer from './BuildingLayer.vue'
import AncientCityLayer from './AncientCityLayer.vue'
import { CITY } from '@/data/city.js'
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
import IncidentLayer from './IncidentLayer.vue'

import { useCityStore } from '@/composables/useCityStore.js'
import { useDataStore } from '@/composables/useDataStore.js'
import { useSiteConfig } from '@/composables/useSiteConfig.js'
import { useGisCity } from '@/gis/useGisCity.js'

const { state } = useCityStore()
// 业务数据图层以「成员版本号」为 key：只有点位增删时才整层重建，读数变化由图层原地刷新
const { members } = useDataStore()
// 站点配置（阶段 4）：地标有增删改时整层重建地标图层；片区改名时重新注册片区标签
const site = useSiteConfig()
const { initGis } = useGisCity()
const ctx = useTresContext()

onMounted(() => {
  const scene = ctx.scene.value
  // 远景压暗，强化“城市漂浮在暗夜里”的观感
  scene.fog = new THREE.FogExp2('#03080f', 0.0034)

  // 高德 GIS 异步接入；失败或未配置 Key 时自动回退，不阻塞渲染
  initGis()
})
</script>

<template>
  <TresPerspectiveCamera :position="[0, 118, 168]" :fov="42" :near="0.5" :far="Math.max(4000, CITY.extent * 12)" />
  <CameraRig />
  <PickingController />
  <DistrictAnchors :key="'da' + site.rev.district" />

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
  <WaterLayer v-if="state.layers.terrain" />
  <AncientCityLayer v-if="state.layers.terrain && CITY.island" />
  <RoadLayer v-if="state.layers.roads" />

  <!-- ============ 城市运行 ============ -->
  <BuildingLayer v-if="state.layers.buildings" />
  <TrafficLayer v-if="state.layers.traffic" />
  <LandmarkLayer :key="'lm' + site.rev.landmark" />
  <SecurityLayer v-if="state.layers.security" :key="'cam' + members.cameras" />
  <IncidentLayer v-if="state.layers.incidents" />
  <EnergyLayer v-if="state.layers.energy" :key="'energy' + members.energy" />
  <EnvLayer v-if="state.layers.environment" :key="'env' + members.env" />
  <NetworkLayer v-if="state.layers.network" />

  <!-- ============ 专题分析 ============ -->
  <UndergroundLayer v-if="state.layers.underground" />
  <EnergyHeatLayer v-if="state.layers.energyHeat" />
  <PopulationLayer v-if="state.layers.population" />
  <TrafficODLayer v-if="state.layers.trafficOD" :key="'od' + members.od" />

  <!-- ============ 后期（自建管线，见组件内注释：修复黑闪） ============ -->
  <EffectsLayer :bloom-intensity="0.82" :luminance-threshold="0.3" />
</template>
