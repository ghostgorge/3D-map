import * as THREE from 'three'

/* ==================================================================
 * 建筑体块材质
 * 实例属性：aHeight(实际高度) / aTint(片区色) / aDelay(生长延迟) / aId(实例序号)
 * 材质 uniform：uGrow(生长进度) / uDim(片区淡出) / uScan(上升扫描高度)
 * 效果：底部辉光渐变 + 楼层横纹 + 棱边高光 + 上升扫描带 + 菲涅尔轮廓
 * ================================================================== */
export function createBuildingMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uScan: { value: 0 },
    uGrow: { value: 0 },
    uDim: { value: 1 },
    uBase: { value: new THREE.Color('#04121f') },
    uNight: { value: 1 },
    uSelected: { value: -1 },
    // 0 = 片区配色（默认） 1 = 能耗强度着色
    uMode: { value: 0 },
  }

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uGrow;

      attribute float aHeight;
      attribute vec3  aTint;
      attribute float aDelay;
      attribute float aId;
      attribute float aEnergy;

      varying vec2  vUv;
      varying float vWorldY;
      varying float vH;
      varying vec3  vTint;
      varying float vId;
      varying float vEnergy;
      varying vec3  vNormalW;
      varying vec3  vViewDir;

      void main() {
        vUv     = uv;
        vTint   = aTint;
        vId     = aId;
        vEnergy = aEnergy;

        // 错峰生长：每栋楼按 aDelay 依次拔地而起
        float g = clamp((uGrow - aDelay) / max(1.0 - aDelay, 0.001), 0.0, 1.0);
        g = g * g * (3.0 - 2.0 * g); // smoothstep 缓动
        vH = max(aHeight * g, 0.0005);

        // BoxGeometry 局部 y ∈ [-0.5, 0.5]，压缩后仍贴地
        vec3 p = position;
        p.y = (p.y + 0.5) * g - 0.5;

        vec4 world = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vWorldY = world.y;

        mat3 nm = mat3(instanceMatrix);
        vNormalW = normalize(nm * normal);
        vViewDir = normalize(cameraPosition - world.xyz);

        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;

      uniform float uTime;
      uniform float uScan;
      uniform float uDim;
      uniform vec3  uBase;
      uniform float uNight;
      uniform float uSelected;
      uniform float uMode;

      varying vec2  vUv;
      varying float vWorldY;
      varying float vH;
      varying vec3  vTint;
      varying float vId;
      varying float vEnergy;
      varying vec3  vNormalW;
      varying vec3  vViewDir;

      // 能耗强度色带：绿(低) → 青 → 黄 → 橙 → 红(高)
      vec3 heatRamp(float t) {
        t = clamp(t, 0.0, 1.0);
        vec3 c0 = vec3(0.18, 0.92, 0.55);
        vec3 c1 = vec3(0.20, 0.80, 0.95);
        vec3 c2 = vec3(1.00, 0.83, 0.36);
        vec3 c3 = vec3(1.00, 0.54, 0.24);
        vec3 c4 = vec3(1.00, 0.23, 0.42);
        if (t < 0.25) return mix(c0, c1, t / 0.25);
        if (t < 0.50) return mix(c1, c2, (t - 0.25) / 0.25);
        if (t < 0.75) return mix(c2, c3, (t - 0.50) / 0.25);
        return mix(c3, c4, (t - 0.75) / 0.25);
      }

      void main() {
        // 归一化楼高 0(地面) -> 1(楼顶)
        float t = clamp(vWorldY / max(vH, 0.001), 0.0, 1.0);

        // 配色：片区色 或 能耗强度色
        vec3 vTintM = mix(vTint, heatRamp(vEnergy) * 0.75, uMode);

        // 主体：底部亮、顶部暗的渐变
        vec3 col = mix(vTintM * 0.85, uBase, smoothstep(0.0, 0.85, t));
        col += vTintM * 0.16 * (1.0 - t);

        // 侧面掩码（屋顶不画窗）
        float sideMask = 1.0 - smoothstep(0.6, 0.9, abs(vNormalW.y));

        // 楼层横纹（每 ~3.2m 一层，单位换算后约 0.064）
        float floors = fract(vWorldY / 0.064);
        float band   = smoothstep(0.62, 0.98, floors) * sideMask;
        col += vTintM * band * 0.30;

        // 竖向窗格（仅侧面）
        float win = step(0.55, fract(vUv.x * 9.0)) * step(0.5, fract(vWorldY / 0.064));
        col += vTintM * win * 0.20 * sideMask;

        // 棱边高光
        vec2 e = min(vUv, 1.0 - vUv);
        float edge = 1.0 - smoothstep(0.0, 0.035, min(e.x, e.y));
        col = mix(col, vTintM * 1.9 + vec3(0.10), edge * 0.75);

        // 楼顶发光冠
        float cap = smoothstep(0.955, 1.0, t);
        col = mix(col, vTintM * 2.4 + vec3(0.18), cap * 0.9);

        // 上升扫描带
        float d    = (vWorldY - uScan);
        float scan = exp(-d * d * 34.0) * step(0.0, vH);
        col += vec3(0.20, 0.85, 1.0) * scan * 1.15;

        // 菲涅尔轮廓辉光
        float fres = pow(1.0 - max(dot(normalize(vNormalW), normalize(vViewDir)), 0.0), 2.6);
        col += vTintM * fres * 0.65;

        // 选中高亮
        float sel = step(0.5, 1.0 - abs(vId - uSelected));
        col = mix(col, vec3(1.0, 0.85, 0.35) * (0.6 + t * 0.8), sel * 0.72);

        // 下钻时非当前片区压暗
        col *= mix(0.14, 1.0, uDim);

        gl_FragColor = vec4(col * uNight, 1.0);
        #include <colorspace_fragment>
      }
    `,
  })
  mat.userData.uniforms = uniforms
  return mat
}

/* ==================================================================
 * 水面材质（东昌湖 / 运河）
 * ================================================================== */
export function createWaterMaterial(opts = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uDeep: { value: new THREE.Color(opts.deep ?? '#031a2e') },
    uShallow: { value: new THREE.Color(opts.shallow ?? '#0a6e9c') },
    uGlow: { value: new THREE.Color(opts.glow ?? '#39d8ff') },
    uOpacity: { value: opts.opacity ?? 0.86 },
    uScale: { value: opts.scale ?? 1 },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform vec3  uDeep, uShallow, uGlow;
      uniform float uOpacity, uScale;
      varying vec2 vUv;
      varying vec3 vWorld;

      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p){
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
                   mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
      }

      void main() {
        vec2 p = vWorld.xz * 0.12 * uScale;

        // 缓慢流动的波纹
        float n = noise(p + vec2(uTime * 0.05, uTime * 0.03)) * 0.6
                + noise(p * 2.3 - vec2(uTime * 0.08, 0.0)) * 0.3;

        vec3 col = mix(uDeep, uShallow, smoothstep(0.28, 0.85, n));

        // 波峰高光
        float crest = smoothstep(0.72, 0.95, n);
        col += uGlow * crest * 0.55;

        // 细密涟漪线（水纹网格）
        float ripple = sin((vWorld.x + vWorld.z) * 2.2 + uTime * 0.9) * 0.5 + 0.5;
        col += uGlow * pow(ripple, 12.0) * 0.22;

        // 扩散的同心水波
        float r = length(vWorld.xz);
        float wave = sin(r * 0.55 - uTime * 1.1) * 0.5 + 0.5;
        col += uGlow * pow(wave, 9.0) * 0.28;

        gl_FragColor = vec4(col, uOpacity);
        #include <colorspace_fragment>
      }
    `,
  })
  mat.userData.uniforms = uniforms
  return mat
}

/* ==================================================================
 * 地面：暗色底 + 发光网格 + 中心雷达波
 * ================================================================== */
export function createGroundMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uGrid: { value: new THREE.Color('#08405f') },
    uBase: { value: new THREE.Color('#01060b') },
    uPulse: { value: new THREE.Color('#00b0d8') },
    uExtent: { value: 220 },
    // 地下透视模式下把地面整体调透明
    uAlpha: { value: 1 },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime, uExtent, uAlpha;
      uniform vec3 uGrid, uBase, uPulse;
      varying vec3 vWorld;

      float gridLine(vec2 p, float step, float w) {
        vec2 g = abs(fract(p / step - 0.5) - 0.5) * step;
        vec2 fw = fwidth(p) * w;
        vec2 l = smoothstep(fw, vec2(0.0), g);
        return max(l.x, l.y);
      }

      void main() {
        vec2 p = vWorld.xz;
        float r = length(p);

        // 双层网格：细网 4 单位(200m) / 粗网 20 单位(1km)
        float fine  = gridLine(p, 4.0,  1.2) * 0.20;
        float coarse= gridLine(p, 20.0, 2.0) * 0.62;

        vec3 col = uBase;
        col += uGrid * (fine + coarse);

        // 中心向外的雷达脉冲环
        float pulse = fract(uTime * 0.11);
        float ring  = smoothstep(0.014, 0.0, abs(r / uExtent - pulse));
        col += uPulse * ring * 0.4 * (1.0 - pulse);

        float ring2 = smoothstep(0.010, 0.0, abs(r / uExtent - fract(pulse + 0.5)));
        col += uPulse * ring2 * 0.22;

        // 边缘渐隐（远处沉入黑暗，拉开明暗层次）
        float fade = 1.0 - smoothstep(uExtent * 0.42, uExtent * 0.92, r);

        gl_FragColor = vec4(col, fade * uAlpha);
        #include <colorspace_fragment>
      }
    `,
  })
  mat.userData.uniforms = uniforms
  return mat
}

/* ==================================================================
 * 流光材质：道路车流 / 数据飞线 / 管网
 * uv.x 为沿线方向
 * ================================================================== */
export function createFlowMaterial(color = '#ffd35c', opts = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(color) },
    uSpeed: { value: opts.speed ?? 0.55 },
    uCount: { value: opts.count ?? 3 },
    uWidth: { value: opts.width ?? 0.06 },
    uBase: { value: opts.base ?? 0.18 },
    uOpacity: { value: opts.opacity ?? 1 },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime, uSpeed, uCount, uWidth, uBase, uOpacity;
      uniform vec3 uColor;
      varying vec2 vUv;

      void main() {
        // 沿线奔跑的光点
        float x = fract(vUv.x * uCount - uTime * uSpeed);
        float head = smoothstep(uWidth, 0.0, abs(x - 0.5));
        float tail = smoothstep(0.34, 0.0, 0.5 - x) * step(x, 0.5) * 0.55;

        // 横向羽化
        float across = 1.0 - smoothstep(0.15, 0.5, abs(vUv.y - 0.5));

        float a = (uBase + head * 1.6 + tail) * across;
        gl_FragColor = vec4(uColor * (0.5 + head * 2.2 + tail), a * uOpacity);
        #include <colorspace_fragment>
      }
    `,
  })
  mat.userData.uniforms = uniforms
  return mat
}

/* ==================================================================
 * 光墙 / 围栏（片区边界、古城墙、警戒区）
 * ================================================================== */
export function createWallMaterial(color = '#00e5ff', opts = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(color) },
    uOpacity: { value: opts.opacity ?? 0.55 },
    uFlow: { value: opts.flow ?? 0.25 },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime, uOpacity, uFlow;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        // 上疏下密的渐隐光墙
        float v = pow(1.0 - vUv.y, 1.8);
        // 横向流动条纹
        float s = sin((vUv.x * 26.0) - uTime * uFlow * 8.0) * 0.5 + 0.5;
        float a = v * (0.55 + s * 0.45) * uOpacity;
        gl_FragColor = vec4(uColor * (0.8 + s * 0.9), a);
        #include <colorspace_fragment>
      }
    `,
  })
  mat.userData.uniforms = uniforms
  return mat
}

/* ==================================================================
 * 扩散光环（雷达 / 能源脉冲 / POI 波纹）
 * ================================================================== */
export function createPulseRingMaterial(color = '#00e5ff', opts = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(color) },
    uSpeed: { value: opts.speed ?? 0.6 },
    uCount: { value: opts.count ?? 3 },
    uOpacity: { value: opts.opacity ?? 0.85 },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime, uSpeed, uCount, uOpacity;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        if (r > 1.0) discard;
        float a = 0.0;
        for (int i = 0; i < 4; i++) {
          if (float(i) >= uCount) break;
          float phase = fract(uTime * uSpeed + float(i) / uCount);
          a += smoothstep(0.05, 0.0, abs(r - phase)) * (1.0 - phase);
        }
        a *= smoothstep(1.0, 0.55, r);
        gl_FragColor = vec4(uColor, a * uOpacity);
        #include <colorspace_fragment>
      }
    `,
  })
  mat.userData.uniforms = uniforms
  return mat
}

/* ==================================================================
 * 雷达扇形扫描
 * ================================================================== */
export function createRadarMaterial(color = '#39f0c3') {
  const uniforms = {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(color) },
    uSpeed: { value: 0.4 },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime, uSpeed;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv - 0.5;
        float r = length(p) * 2.0;
        if (r > 1.0) discard;
        float ang = atan(p.y, p.x);
        float sweep = fract((ang / 6.2831853) - uTime * uSpeed);
        // 拖尾扇形
        float a = pow(1.0 - sweep, 7.0) * 0.9;
        // 同心刻度圈
        float rings = smoothstep(0.03, 0.0, abs(fract(r * 4.0) - 0.5) - 0.46) * 0.10;
        a = a * smoothstep(1.0, 0.2, r) * 0.42 + rings;
        gl_FragColor = vec4(uColor, a);
        #include <colorspace_fragment>
      }
    `,
  })
  mat.userData.uniforms = uniforms
  return mat
}

/* ==================================================================
 * 光柱（能源节点 / 告警 / 环境微站）
 * ================================================================== */
export function createBeamMaterial(color = '#b48cff', opts = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(color) },
    uOpacity: { value: opts.opacity ?? 0.6 },
    uSpeed: { value: opts.speed ?? 0.8 },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime, uOpacity, uSpeed;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float fade = pow(1.0 - vUv.y, 1.6);
        float flow = smoothstep(0.5, 1.0, sin((vUv.y * 5.0 - uTime * uSpeed) * 6.2831853) * 0.5 + 0.5);
        float rim  = 1.0 - smoothstep(0.0, 0.5, abs(vUv.x - 0.5));
        gl_FragColor = vec4(uColor * (1.0 + flow), (fade * 0.7 + flow * 0.5) * rim * uOpacity);
        #include <colorspace_fragment>
      }
    `,
  })
  mat.userData.uniforms = uniforms
  return mat
}

/** 统一推进所有已注册材质的 uTime */
export class ClockBus {
  constructor() {
    this.mats = new Set()
  }
  add(mat) {
    if (mat?.userData?.uniforms?.uTime) this.mats.add(mat)
    return mat
  }
  tick(elapsed) {
    for (const m of this.mats) m.userData.uniforms.uTime.value = elapsed
  }
  dispose() {
    for (const m of this.mats) m.dispose()
    this.mats.clear()
  }
}
