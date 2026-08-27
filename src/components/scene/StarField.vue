<script setup>
/**
 * 夜空背景：半球星点 + 地平线辉光带。
 * 纯装饰层，不参与拾取。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { mulberry32 } from '@/data/city.js'

const root = new THREE.Group()
const rand = mulberry32(31415)

/* ---------- 星点 ---------- */
const N = 1400
const pos = new Float32Array(N * 3)
const size = new Float32Array(N)
const seed = new Float32Array(N)
for (let i = 0; i < N; i++) {
  // 半球分布，避开地平线以下
  const theta = rand() * Math.PI * 2
  const phi = Math.acos(rand() * 0.92 + 0.02)
  const r = 620 + rand() * 220
  pos[i * 3] = Math.sin(phi) * Math.cos(theta) * r
  pos[i * 3 + 1] = Math.cos(phi) * r
  pos[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r
  size[i] = 1 + rand() * 3.4
  seed[i] = rand()
}
const geo = new THREE.BufferGeometry()
geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))

const mat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 } },
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */ `
    uniform float uTime;
    attribute float aSize;
    attribute float aSeed;
    varying float vA;
    varying float vSeed;
    void main() {
      vSeed = aSeed;
      // 呼吸闪烁
      vA = 0.35 + 0.65 * (sin(uTime * (0.4 + aSeed * 1.6) + aSeed * 60.0) * 0.5 + 0.5);
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = aSize;
      gl_Position = projectionMatrix * mv;
    }
  `,
  fragmentShader: /* glsl */ `
    varying float vA;
    varying float vSeed;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      // 偏冷 / 偏暖两类星色
      vec3 c = mix(vec3(0.70, 0.88, 1.0), vec3(1.0, 0.92, 0.78), step(0.78, vSeed));
      gl_FragColor = vec4(c, smoothstep(0.5, 0.0, d) * vA * 0.85);
    }
  `,
})
const stars = new THREE.Points(geo, mat)
stars.frustumCulled = false
root.add(stars)

/* ---------- 地平线辉光 ---------- */
const halo = new THREE.Mesh(
  new THREE.CylinderGeometry(700, 700, 190, 48, 1, true),
  new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color('#05263f') } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        // 只在贴近地平线处发光
        float a = pow(1.0 - abs(vUv.y - 0.28) * 2.6, 3.0);
        gl_FragColor = vec4(uColor, clamp(a, 0.0, 1.0) * 0.3);
      }
    `,
  }),
)
halo.position.y = 40
root.add(halo)

const { onBeforeRender } = useLoop()
onBeforeRender(({ elapsed }) => {
  mat.uniforms.uTime.value = elapsed
  stars.rotation.y = elapsed * 0.004
})

onBeforeUnmount(() => {
  geo.dispose()
  mat.dispose()
  halo.geometry.dispose()
  halo.material.dispose()
})
</script>

<template>
  <primitive :object="root" />
</template>
