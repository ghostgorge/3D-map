import * as THREE from 'three'

/**
 * 沿折线生成水平带状面（道路 / 河道 / 车流轨道）。
 * @param {[number,number][]} pts XZ 折线
 * @param {number} width 带宽
 * @param {number} y 高度
 * @returns BufferGeometry，uv.x 沿线归一化(0-1)，uv.y 横向(0-1)
 */
export function ribbonGeometry(pts, width, y = 0) {
  const half = width / 2
  const pos = []
  const uv = []
  const idx = []

  // 累计长度，用于 uv.x
  const lens = [0]
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0]
    const dz = pts[i][1] - pts[i - 1][1]
    lens.push(lens[i - 1] + Math.hypot(dx, dz))
  }
  const total = lens[lens.length - 1] || 1

  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)]
    const next = pts[Math.min(pts.length - 1, i + 1)]
    let tx = next[0] - prev[0]
    let tz = next[1] - prev[1]
    const tl = Math.hypot(tx, tz) || 1
    tx /= tl
    tz /= tl
    // XZ 平面法向
    const nx = -tz
    const nz = tx

    const [x, z] = pts[i]
    pos.push(x + nx * half, y, z + nz * half)
    pos.push(x - nx * half, y, z - nz * half)
    const u = lens[i] / total
    uv.push(u, 1, u, 0)
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = i * 2
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  g.userData.length = total
  return g
}

/**
 * 沿折线生成竖直光墙（片区边界、古城墙、警戒面）。
 * uv.x 沿线，uv.y 由下(0)到上(1)。
 *
 * ⚠ 必须带法线。这里绝大多数使用方是不受光的 ShaderMaterial，法线用不上，
 * 但只要有一处配了 MeshStandardMaterial（古城岛的侧壁就是），
 * 缺失的 normal 属性会让着色器拿到 vec3(0)，normalize(vec3(0)) 出 NaN，
 * NaN 片元再被 Bloom 的模糊核摊开，最终在画面上炸出一块块 32×32 的纯黑方块。
 * 法线在这里现算，成本可以忽略，但能从根上堵掉这个坑。
 */
export function wallGeometry(pts, height, closed = false) {
  const p = closed ? [...pts, pts[0]] : pts
  const pos = []
  const uv = []
  const nor = []
  const idx = []

  const lens = [0]
  for (let i = 1; i < p.length; i++) {
    lens.push(lens[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]))
  }
  const total = lens[lens.length - 1] || 1

  // 上一段有效法线，用于兜底重复点造成的零长度线段
  let nx = 0
  let nz = 1
  for (let i = 0; i < p.length; i++) {
    const prev = p[Math.max(0, i - 1)]
    const next = p[Math.min(p.length - 1, i + 1)]
    const tx = next[0] - prev[0]
    const tz = next[1] - prev[1]
    const tl = Math.hypot(tx, tz)
    // 只有切线可求时才更新法线，退化点沿用上一个，避免除零
    if (tl > 1e-6) {
      nx = -tz / tl
      nz = tx / tl
    }

    const [x, z] = p[i]
    pos.push(x, 0, z, x, height, z)
    const u = lens[i] / total
    uv.push(u, 0, u, 1)
    nor.push(nx, 0, nz, nx, 0, nz)
  }
  for (let i = 0; i < p.length - 1; i++) {
    const a = i * 2
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setIndex(idx)
  g.userData.length = total
  return g
}

/** 圆角矩形路径点（XZ） */
export function roundedRectPts(minX, minZ, maxX, maxZ, radius, seg = 6) {
  const pts = []
  const r = Math.min(radius, (maxX - minX) / 2, (maxZ - minZ) / 2)
  const corners = [
    [maxX - r, maxZ - r, 0],
    [minX + r, maxZ - r, Math.PI / 2],
    [minX + r, minZ + r, Math.PI],
    [maxX - r, minZ + r, -Math.PI / 2],
  ]
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (i / seg) * (Math.PI / 2)
      pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r])
    }
  }
  return pts
}

/**
 * 由真实多边形环生成水平面（东昌湖水面、古城岛台等）。
 *
 * 早先这里是"圆角矩形外轮廓 + 中央方岛挖洞"的近似做法，
 * 现在外轮廓与洞口都直接吃 GIS 实测岸线，所以只保留通用的成面逻辑。
 *
 * @param {[number,number][]} ring 外轮廓（XZ，无需闭合）
 * @param {[number,number][][]} holes 洞口环（古城岛、湖心小岛）
 */
export function polygonGeometry(ring, holes = []) {
  // ⚠ rotateX(-90°) 会把 shape 的 (x, y) 映射到场景的 (x, -y)，
  // 也就是南北翻转。轮廓是对称圆角矩形时看不出来，换成真实岸线就会镜像，
  // 所以这里先把 z 取反喂进 shape，转完正好落回原始朝向。
  const shape = new THREE.Shape()
  ring.forEach(([x, z], i) => (i === 0 ? shape.moveTo(x, -z) : shape.lineTo(x, -z)))
  shape.closePath()

  for (const h of holes) {
    if (!h || h.length < 3) continue
    const path = new THREE.Path()
    h.forEach(([x, z], i) => (i === 0 ? path.moveTo(x, -z) : path.lineTo(x, -z)))
    path.closePath()
    shape.holes.push(path)
  }

  const g = new THREE.ShapeGeometry(shape)
  // ShapeGeometry 生成在 XY 平面，转到 XZ
  g.rotateX(-Math.PI / 2)
  normalizeUV(g)
  return g
}

/** 依据包围盒把 uv 归一到 0-1 */
export function normalizeUV(geometry) {
  geometry.computeBoundingBox()
  const bb = geometry.boundingBox
  const sx = bb.max.x - bb.min.x || 1
  const sz = bb.max.z - bb.min.z || 1
  const posAttr = geometry.attributes.position
  const uv = new Float32Array(posAttr.count * 2)
  for (let i = 0; i < posAttr.count; i++) {
    uv[i * 2] = (posAttr.getX(i) - bb.min.x) / sx
    uv[i * 2 + 1] = (posAttr.getZ(i) - bb.min.z) / sz
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  return geometry
}

/** 折线重采样加密（让飞线/河道更顺滑） */
export function resample(pts, divisions = 6) {
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)))
  return curve.getPoints(pts.length * divisions).map((v) => [v.x, v.z])
}

/** 两点间的抛物线飞线曲线 */
export function arcCurve(from, to, lift = 0.28) {
  const a = new THREE.Vector3(from[0], 0.4, from[1])
  const b = new THREE.Vector3(to[0], 0.4, to[1])
  const mid = a.clone().add(b).multiplyScalar(0.5)
  mid.y = a.distanceTo(b) * lift + 6
  return new THREE.QuadraticBezierCurve3(a, mid, b)
}

/** 折线总长 */
export function polylineLength(pts) {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  return s
}

/**
 * 预计算累计弧长的折线采样器（逐帧热路径用）。
 *
 * samplePolyline 每次调用都要重算整条折线长度（两趟 hypot）并分配新对象；
 * 车流层 1200 辆车 × 60fps 每秒就是 7 万次全量遍历 + 7 万个临时对象。
 * 这里一次性算好累计长度，采样时二分查找段号，并写入调用方提供的 out，零分配。
 */
export function createPolylineSampler(pts) {
  const n = pts.length
  const cum = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  }
  const length = cum[n - 1] || 0

  function sample(t, out) {
    if (n < 2 || length === 0) {
      const p = pts[n - 1] ?? [0, 0]
      out.x = p[0]
      out.z = p[1]
      out.dirX = 1
      out.dirZ = 0
      return out
    }
    const target = (((t % 1) + 1) % 1) * length
    // 找到第一个 cum[i] >= target 的 i（i ∈ [1, n-1]）
    let lo = 1
    let hi = n - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (cum[mid] < target) lo = mid + 1
      else hi = mid
    }
    const a = pts[lo - 1]
    const b = pts[lo]
    const seg = cum[lo] - cum[lo - 1]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const f = seg === 0 ? 0 : (target - cum[lo - 1]) / seg
    out.x = a[0] + dx * f
    out.z = a[1] + dz * f
    out.dirX = dx / (seg || 1)
    out.dirZ = dz / (seg || 1)
    return out
  }

  return { length, sample }
}

/** 按弧长取折线上一点（t: 0-1），返回 { x, z, dirX, dirZ } */
export function samplePolyline(pts, t) {
  const total = polylineLength(pts)
  let target = ((t % 1) + 1) % 1
  target *= total
  let acc = 0
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0]
    const dz = pts[i][1] - pts[i - 1][1]
    const seg = Math.hypot(dx, dz)
    if (acc + seg >= target) {
      const f = seg === 0 ? 0 : (target - acc) / seg
      return {
        x: pts[i - 1][0] + dx * f,
        z: pts[i - 1][1] + dz * f,
        dirX: dx / (seg || 1),
        dirZ: dz / (seg || 1),
      }
    }
    acc += seg
  }
  const last = pts[pts.length - 1]
  return { x: last[0], z: last[1], dirX: 1, dirZ: 0 }
}

/* ==================================================================
 * 地标模型（程序化生成，非写实但形制可辨）
 * 说明：为在 10km 尺度下保持可读性，地标做了约 4~6 倍的体量夸张。
 * ================================================================== */

const heritageWood = () =>
  new THREE.MeshStandardMaterial({
    color: '#8a3b28',
    emissive: '#ff6a3c',
    emissiveIntensity: 0.55,
    roughness: 0.7,
    metalness: 0.1,
  })

const heritageRoof = () =>
  new THREE.MeshStandardMaterial({
    color: '#1a2f45',
    emissive: '#3fd0ff',
    emissiveIntensity: 0.8,
    roughness: 0.4,
    metalness: 0.35,
  })

const stoneBase = () =>
  new THREE.MeshStandardMaterial({
    color: '#243a52',
    emissive: '#1c6f9e',
    emissiveIntensity: 0.45,
    roughness: 0.85,
    metalness: 0.05,
  })

// 4 边形 CylinderGeometry 旋转 45° 后是个正方棱台，
// 其"半径"是外接圆半径，需要乘 √2 才等于正方形的半边长。
const S2 = Math.SQRT2

/**
 * 中式重檐：一块出挑深远的檐口薄板 + 其上的四角攒尖屋面。
 * @param halfSide 檐口的正方形半边长（决定出檐深度）
 * @param topHalf  屋脊处的半边长
 */
function tierRoof(halfSide, topHalf, h, mat) {
  const g = new THREE.Group()

  // 檐口薄板：出檐是中式楼阁最醒目的特征，做得薄而宽
  const eave = new THREE.Mesh(
    new THREE.CylinderGeometry(halfSide * S2, halfSide * S2 * 0.97, h * 0.16, 4, 1),
    mat,
  )
  eave.rotation.y = Math.PI / 4
  eave.position.y = h * 0.08
  g.add(eave)

  // 攒尖屋面
  const roof = new THREE.Mesh(
    new THREE.CylinderGeometry(topHalf * S2, halfSide * S2 * 0.94, h * 0.86, 4, 1),
    mat,
  )
  roof.rotation.y = Math.PI / 4
  roof.position.y = h * 0.16 + h * 0.43
  g.add(roof)

  g.userData.height = h
  return g
}

/**
 * 光岳楼：砖砌墩台 + 四层木构楼阁 + 四重檐十字脊 + 宝顶
 */
export function buildGuangyueTower(scale = 1) {
  const g = new THREE.Group()
  const wood = heritageWood()
  const roof = heritageRoof()
  const stone = stoneBase()

  // 墩台（下大上小，四面开拱门通四条大街）
  const base = new THREE.Mesh(new THREE.CylinderGeometry(1.72 * S2, 1.9 * S2, 1.5, 4, 1), stone)
  base.rotation.y = Math.PI / 4
  base.position.y = 0.75
  g.add(base)

  // 拱门（四面各开一个，正对东南西北大街）
  const gate = new THREE.MeshStandardMaterial({ color: '#02060c', emissive: '#ffb454', emissiveIntensity: 0.9 })
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2
    const arch = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.9, 0.3), gate)
    arch.position.set(Math.sin(a) * 1.76, 0.45, Math.cos(a) * 1.76)
    arch.rotation.y = a
    g.add(arch)
  }

  // 台顶压边（露台栏杆）
  const coping = new THREE.Mesh(new THREE.BoxGeometry(3.86, 0.14, 3.86), roof)
  coping.position.y = 1.57
  g.add(coping)

  // 四层楼身，逐层明显收分，每层一重檐。
  // 出檐控制在楼身的 1.35 倍：够宽才有中式意味，太宽则各层连成一坨。
  let y = 1.64
  const tiers = [
    { half: 1.14, bh: 0.7, rh: 0.5 },
    { half: 0.92, bh: 0.58, rh: 0.44 },
    { half: 0.72, bh: 0.48, rh: 0.38 },
    { half: 0.55, bh: 0.4, rh: 0.46 },
  ]
  for (const t of tiers) {
    const body = new THREE.Mesh(new THREE.BoxGeometry(t.half * 2, t.bh, t.half * 2), wood)
    body.position.y = y + t.bh / 2
    g.add(body)
    y += t.bh

    const rf = tierRoof(t.half * 1.35, t.half * 0.34, t.rh, roof)
    rf.position.y = y
    g.add(rf)
    y += t.rh
  }

  // 宝顶
  const gold = new THREE.MeshStandardMaterial({
    color: '#ffd35c',
    emissive: '#ffc24a',
    emissiveIntensity: 2.0,
  })
  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), gold)
  finial.position.y = y + 0.14
  g.add(finial)
  const spire = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.5, 8), gold)
  spire.position.y = y + 0.5
  g.add(spire)

  g.scale.setScalar(scale)
  g.userData.height = (y + 0.78) * scale
  return g
}

/** 聊城铁塔：十三级八角楼阁式 */
export function buildIronPagoda(scale = 1) {
  const g = new THREE.Group()
  const iron = new THREE.MeshStandardMaterial({
    color: '#2b3a4a',
    emissive: '#5fd8ff',
    emissiveIntensity: 0.7,
    roughness: 0.55,
    metalness: 0.7,
  })
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.72, 0.4, 8), stoneBase())
  base.position.y = 0.2
  g.add(base)

  let y = 0.4
  for (let i = 0; i < 13; i++) {
    const k = 1 - i / 15
    const r = 0.42 * k
    const h = 0.16 * k + 0.05
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.9, r, h, 8), iron)
    body.position.y = y + h / 2
    g.add(body)
    y += h
    const eave = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.95, r * 1.5, 0.07, 8), iron)
    eave.position.y = y + 0.035
    g.add(eave)
    y += 0.07
  }
  const top = new THREE.Mesh(
    new THREE.ConeGeometry(0.1, 0.42, 8),
    new THREE.MeshStandardMaterial({ color: '#ffd35c', emissive: '#ffd35c', emissiveIntensity: 2 }),
  )
  top.position.y = y + 0.21
  g.add(top)

  g.scale.setScalar(scale)
  g.userData.height = (y + 0.42) * scale
  return g
}

/** 山陕会馆：戏楼 + 钟鼓楼 + 大殿的院落组合 */
export function buildGuildHall(scale = 1) {
  const g = new THREE.Group()
  const wood = heritageWood()
  const roof = heritageRoof()

  const hall = (w, d, h, x, z, roofH) => {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wood)
    body.position.set(x, h / 2, z)
    g.add(body)
    const r = new THREE.Mesh(new THREE.CylinderGeometry(0.001, Math.max(w, d) * 0.78, roofH, 4, 1), roof)
    r.rotation.y = Math.PI / 4
    r.position.set(x, h + roofH / 2, z)
    g.add(r)
    return h + roofH
  }

  // 院墙
  const wall = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.34, 3.4), stoneBase())
  wall.position.y = 0.17
  g.add(wall)

  hall(1.5, 1.1, 0.7, -1.4, 0, 0.5) // 戏楼
  hall(1.7, 1.3, 0.62, 1.3, 0, 0.55) // 大殿
  // 钟鼓楼
  for (const z of [-1.0, 1.0]) {
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.9, 0.52), wood)
    t.position.set(0, 0.45, z)
    g.add(t)
    const r = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.5, 0.36, 4, 1), roof)
    r.rotation.y = Math.PI / 4
    r.position.set(0, 1.06, z)
    g.add(r)
  }

  g.scale.setScalar(scale)
  g.userData.height = 1.4 * scale
  return g
}

/** 水城明珠大剧场：球形穹顶 */
export function buildPearlTheatre(scale = 1) {
  const g = new THREE.Group()
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(1.5, 32, 18, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({
      color: '#0a2b45',
      emissive: '#2ea7ff',
      emissiveIntensity: 0.9,
      roughness: 0.25,
      metalness: 0.6,
      transparent: true,
      opacity: 0.82,
    }),
  )
  dome.position.y = 0.24
  g.add(dome)

  // 穹顶经线骨架
  const rib = new THREE.MeshStandardMaterial({
    color: '#0ff',
    emissive: '#00e5ff',
    emissiveIntensity: 2.2,
  })
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2
    const arc = new THREE.Mesh(new THREE.TorusGeometry(1.52, 0.018, 6, 32, Math.PI), rib)
    arc.rotation.set(0, a, Math.PI / 2)
    arc.position.y = 0.24
    g.add(arc)
  }
  const base = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.9, 0.24, 32), stoneBase())
  base.position.y = 0.12
  g.add(base)

  g.scale.setScalar(scale)
  g.userData.height = 1.8 * scale
  return g
}

/** 通用现代地标（万达 / 医院 / 数据中心 / 车站等）—— 带发光冠的塔楼 */
export function buildTowerLandmark(height, color, scale = 1) {
  const g = new THREE.Group()
  const c = new THREE.Color(color)
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1.5, height, 1.5),
    new THREE.MeshStandardMaterial({
      color: '#071b2e',
      emissive: c,
      emissiveIntensity: 0.5,
      roughness: 0.3,
      metalness: 0.75,
    }),
  )
  body.position.y = height / 2
  g.add(body)

  // 裙楼
  const podium = new THREE.Mesh(
    new THREE.BoxGeometry(2.6, height * 0.22, 2.6),
    new THREE.MeshStandardMaterial({ color: '#0a2338', emissive: c, emissiveIntensity: 0.35, metalness: 0.6 }),
  )
  podium.position.y = height * 0.11
  g.add(podium)

  // 发光冠
  const crown = new THREE.Mesh(
    new THREE.BoxGeometry(1.62, 0.12, 1.62),
    new THREE.MeshBasicMaterial({ color: c }),
  )
  crown.position.y = height + 0.06
  g.add(crown)

  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.03, 0.05, height * 0.3, 6),
    new THREE.MeshBasicMaterial({ color: '#ffffff' }),
  )
  mast.position.y = height + height * 0.15
  g.add(mast)

  g.scale.setScalar(scale)
  g.userData.height = (height + height * 0.3) * scale
  return g
}

/** 监控杆：立杆 + 云台 + 视锥 */
export function buildCameraPole(coneMat) {
  const g = new THREE.Group()
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.03, 0.04, 1.0, 5),
    new THREE.MeshStandardMaterial({ color: '#12384f', emissive: '#39f0c3', emissiveIntensity: 0.5 }),
  )
  pole.position.y = 0.5
  g.add(pole)

  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.09, 8, 6),
    new THREE.MeshStandardMaterial({ color: '#39f0c3', emissive: '#39f0c3', emissiveIntensity: 1.8 }),
  )
  head.position.set(0.1, 1.0, 0)
  g.add(head)

  // 视锥（朝 +X 倾斜向下）
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.85, 2.6, 14, 1, true), coneMat)
  cone.rotation.z = Math.PI / 2 + 0.42
  cone.position.set(1.25, 0.62, 0)
  g.add(cone)

  return g
}
