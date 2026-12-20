# 聊城 · 东昌府区 智慧城市三维可视化平台

基于 **TvT.js** 技术栈（Three.js + Vue 3 + TresJS）构建的东昌府区 3D 城市街景可视化平台，
鼠标可交互，按 **功能模块** 与 **空间层级** 双维度分层显示，并接入 **高德 GIS** 还原真实城市形态。

参考视觉：`bjblackhole.com` 智慧城市方案页的暗色科技风格。

---

## 快速开始

```bash
npm install
```

复制凭据模板并填入自己的高德 Key：

```bash
cp .env.example .env
```

```bash
npm run dev
```

打开 http://127.0.0.1:5178

> **没有配置 Key 也能跑。** GIS 图层会显示「未配置 Key · 用内置布局」，
> 其余 13 个图层与全部交互完全正常。

### 接入后端（可选）

默认 `VITE_DATA_SOURCE=mock`，业务数据在浏览器里模拟，不需要后端。
要演示「真实数据接入」或多块大屏共享同一份实时数据时：

```bash
# 终端 1：后端。不配数据库也能跑（内存仓库）。演示时在 .env 里打开 DEMO_USERS=1
cd server && npm install && cp .env.example .env && npm run dev

# 终端 2：前端，切到 WebSocket 数据源
VITE_DATA_SOURCE=ws npm run dev
```

接入后端后需要登录。`DEMO_USERS=1` 时登录页会列出演示账号（领导 / 值班员 / 两个部门的处置员），点一下即可进入；
mock 模式没有后端，登录页直接点选角色。账号、角色和审计见 [docs/API.md](docs/API.md) 第 7 节。

顶栏右上角的标识显示当前数据源：`MOCK · 模拟数据` / `WS · 实时` / `WS · 离线 · 兜底数据`；旁边是当前用户，点开可改口令、进配置后台（管理员）、退出。

一键部署（PostGIS + 后端 + nginx）：

```bash
cp .env.example .env    # 填写 INGEST_TOKEN、JWT_SECRET、ADMIN_PASSWORD（以及可选的 AMAP_SECURITY_CODE）
docker compose up -d --build
# 打开 http://localhost:8080
```

对接方式、字段说明和 curl 示例见 **[docs/API.md](docs/API.md)**。

---

## ⚠️ 关于高德凭据的安全提醒

`.env` 里的 `VITE_AMAP_SECURITY_CODE`（安全密钥）**会随前端代码下发到浏览器**，
任何访问者都能从网络面板里读到。这是 JSAPI 2.0 `securityJsCode` 模式的固有特性，
只适合不跑后端的本地调试。

**阶段 3 起已内置「代理服务器」模式**：把安全密钥配在后端的 `AMAP_SECURITY_CODE`，前端只留 `VITE_AMAP_KEY`，
JSAPI 的请求经本站 `/_AMapService` 由后端附加密钥后转发（要求登录，防止被借道刷量）。
docker compose 已按这种方式配置，前端镜像里不再有安全密钥。详见 [docs/API.md](docs/API.md) 第 7 节、
[高德官方说明](https://lbs.amap.com/api/javascript-api-v2/guide/abc/jscode)。

当前仓库中的密钥曾在聊天中明文出现过，**建议先到控制台轮换一次**。
`.env` 已加入 `.gitignore`，不会入库（此前仓库里缺少 `.gitignore` 文件，现已补上）。

---

## 修复：不定时黑闪

> **状态：已解决（用户实测确认）。**
> 最终成因是后期管线（EffectComposer）的抗锯齿/辉光配置，
> 修法见下方「第五轮」。定论一句话：
> **渲染器 `antialias:false` + composer `multisampling:0` + `mipmapBlur:false`
> + 用 SMAA 做抗锯齿**，黑帧率从 ~1.3% 降到 0，且无锯齿/无黑块。
> （曾试过 `multisampling:4`，反而引入锯齿和片区间黑块，见第七轮。）
>
> 排查绕了五轮，方向反复出错。前四轮修掉的是另一类真实缺陷
> （尺寸守卫、composer 尺寸同步、three/Vue 样式争夺），都值得保留，
> 但都不是用户那次黑闪的原因。教训：应更早把诊断做进页面，而不是靠截图推理。
> 下面完整记录每一轮，供日后类似问题参考。

### 第一轮（不够）：后期管线在尺寸异常时什么都不画

`@tresjs/post-processing` 的 `EffectComposerPmndrs` 用
`renderer.replaceRenderFunction()` 接管了整条渲染管线，而它的守卫是：

```js
if (props.enabled && renderer.instance && effectComposer.value
    && sizes.width.value && sizes.height.value) { ...render... }
```

条件不成立时它**什么都不画**，原渲染函数又已经被替换掉 —— 这一帧画布空无一物。
改用自建的 [`EffectsLayer.vue`](src/components/scene/EffectsLayer.vue) 直接驱动
`postprocessing`，composer 没就绪就退回 `renderer.render(scene, camera)`。

**但黑闪仍在** —— 因为画布本身已经是 0×0 了，兜底渲染画进一张空缓冲，救不回来。

### 第二轮（根因）：画布尺寸被锁死在 0

实测捕获（`innerWidth=1280 / innerHeight=720`，而 `canvas.width/height = 0×0`）：

**① TresJS 的尺寸来源会静默锁死。**
`useSizes` 在 `windowSize` 模式下用 VueUse 的 `useWindowSize()`，它**只在 window 的
resize 事件里**重新读取 `innerWidth/innerHeight`。若页面在尺寸尚未确定时完成挂载
（后台标签页打开、最小化后恢复、bfcache 返回、切换显示器/虚拟桌面），
`innerWidth` 之后会静默变成正常值而**不派发 resize** —— 这个值就被永久锁死在 0。

**② TresJS 拿这个 0 去 setSize，且毫无防护：**

```js
watch([sizes.width, sizes.height, isInitialized], () => {
  renderer.setSize(sizes.width.value, sizes.height.value)   // ← setSize(0, 0)
})
```

`WebGLRenderer.setSize(0,0)` 把 canvas 的 backing store 置为 0×0，画布内容作废 —— 黑屏。

**③ 还会连带死锁。** ready 事件的触发条件是
`renderer.domElement.width && renderer.domElement.height`，画布为 0 时 ready 永不触发，
渲染循环不启动，`TresCanvas` 的插槽（整个 `CityScene`）根本不挂载 ——
于是任何写在场景**内部**的补救代码都没机会执行。

决定性验证：手动 `window.dispatchEvent(new Event('resize'))`，画布立刻从 `0×0` 恢复 `1280×720`。

### 修法（三层）

| 层 | 文件 | 作用 |
| --- | --- | --- |
| **视口守卫** | [`useViewportGuard.js`](src/composables/useViewportGuard.js) | 运行在 **TresCanvas 外部**（否则会被 ③ 的死锁挡住）。发现「布局有尺寸、缓冲为 0」就补派一次 resize 事件，把 VueUse 锁死的值解开 |
| **尺寸守卫** | [`renderGuard.js`](src/three/renderGuard.js) | 拦截 `renderer.setSize`，拒绝一切退化尺寸（`<1`、`NaN`、半零），从源头杜绝 0×0 画布；并用 ResizeObserver + 多事件 + 500ms 兜底轮询自愈 |
| **逐帧兜底** | `renderGuard.ensure()`，由 `EffectsLayer` 每帧调用 | 快速路径只读两个属性、不触发布局；一旦发现缓冲退化就**同帧**修复，做到 0 黑帧（只靠轮询实测要 ~55ms ≈ 3 帧） |

### 实测结果

```
① 退化 setSize 拦截      setSize(0,0) / (1280,0) / (NaN,NaN) → 画布稳定 1280x720，blocked=3
② 自愈                   强制缓冲 0x0 → 55ms 由轮询恢复
③ 逐帧兜底               强制缓冲 0x0 → ensure() 同帧恢复，0 黑帧
④ 压力测试 200 轮        blocked=400, heals=11, 退化帧 0，合法 resize(1024,600) 不受影响
⑤ 真实页面加载           viewportGuard.lastReason = "zero-backing-store"
                         ← 该 bug 在实际加载中被捕获并自动修复
```

第 ⑤ 条是最有说服力的：这个 bug 确实会在正常打开页面时发生，守卫把它接住了。

### 第三轮：画面只渲染一块、其余全黑

现象不是整屏闪黑，而是**画布只有一个子矩形有内容，其余是纯黑**，
而 HUD 标签（DOM）仍铺满全宽 —— 说明标签用的视口尺寸和渲染器实际用的尺寸对不上。

**根因：EffectComposer 的 render target 与画布尺寸失步。**

`renderGuard` 最初只在自愈路径 `heal()` 里通知 composer；
而 TresJS **正常**调用 `renderer.setSize()` 时（窗口 resize、DPR 变化、初始定尺）
守卫直接放行，没有同步 composer。于是画布变大、composer 缓冲还是旧的小尺寸，
合成结果只写进画布的一个子矩形，其余是未初始化的黑色。

`EffectsLayer` 里那个 `watch(ctx.sizes)` 也救不了 —— Vue 的 watch 是异步的，
中间必然漏出至少一帧「大画布 + 小缓冲」的错配帧，那一帧就是黑块。

复现数据（画布 2560×1080 / composer 停在 1280×720）：

```
canvas=2560x1080  composerBuf=1280x720  inSync=false
→ composer 只覆盖 33.3% 的画布，66.7% 是黑的
```

**修法**（两处，都在 `renderGuard.js` / `EffectsLayer.vue`）：

1. 守卫在**每一次**被接受的 `setSize` 之后**同步**回调 `composer.setSize()`，
   绝不依赖异步 watch；`composer.setSize()` 内部会回调 `renderer.setSize()`，用 `syncing` 标志挡住重入
2. 渲染函数每帧比对 `composer.inputBuffer` 与画布尺寸，不一致就地修正，兜住一切意料之外的改尺寸

实测（含 2560×1080 超宽屏与 DPR 切换）：

```
renderer.setSize(2560,1080) → canvas=2560x1080 composerBuf=2560x1080 inSync=true
renderer.setSize(1280,720)  → canvas=1280x720  composerBuf=1280x720  inSync=true
setPixelRatio(2)            → canvas=2560x1440 composerBuf=2560x1440 inSync=true
setPixelRatio(1)            → canvas=1280x720  composerBuf=1280x720  inSync=true
```

### 第四轮：拖动鼠标才出现的黑块（真正的元凶）

关键线索是用户给的一句话：**「静止不动不会出现问题，只要拖动鼠标就出现」**，
以及两张截图里黑区的位置和宽度都不一样 —— 说明画布的 **CSS 尺寸**在变动。

**根因：three 和 Vue 在抢画布的内联样式。**

three 的 `WebGLRenderer.setSize(width, height, updateStyle = true)` 里：

```js
if ( updateStyle === true ) {
  canvas.style.width  = width + 'px';    // 写死内联 px
  canvas.style.height = height + 'px';
}
```

`updateStyle` **默认就是 true**，而 TresJS 的 size watch 是用两个参数调它的，
于是每次都会往画布上写内联 px。

同时 TresCanvas 是用 Vue 的 style 绑定给画布设 `width:100%; height:100%` 的。
两者写的是同一个 `style` 属性，**谁后跑谁赢**。一旦 `sizes` 里的值和真实视口不一致
（`useWindowSize` 被锁死过就会这样），画布 CSS 就被压成一个偏小的 px 值，
露出近黑的页面背景 `--bg-0: #03080f` —— 而 HUD 是独立的 DOM 层，照常铺满全宽。
这就是「只渲染一条、其余全黑，但标签还在」的画面。

复现（视口 2560×1080）：

```
注入过期内联 px:  cssStyle=900px  clientBox=900x1080  backing=2560x1080  parent=2560x1080
                  → 画布只占 900px，其余 1660px 露出黑底
ensure() 之后:    cssStyle=100%   clientBox=2560x1080 backing=2560x1080  parent=2560x1080
```

**为什么偏偏拖动时发作：** 拾取器原先在每个 `pointermove` 里调
`getBoundingClientRect()`（强制同步布局），并且每次都回写 `hoverX/hoverY/hovered`
到响应式 store。拖动时这两件事每帧都在发生，既把主线程拖垮，
又不断强制刷新布局把待生效的样式变更立刻应用出来。静止时没有这些操作，所以看不到。

**修法（四处）：**

1. 守卫里**永远传 `updateStyle = false`** —— three 再也不碰画布样式，
   布局尺寸的唯一真相交给 CSS 的 `100%`
2. `restoreCssSizing()` 在 setSize / `ensure()` / 初始化时把内联样式钉回 `100%`
   （字符串比较，不触发布局）
3. `measure()` 改为读**父容器** `.scene-layer`，绝不读 `canvas.clientWidth` ——
   画布尺寸正是被控制的量，读它会让错误尺寸自我强化、永久锁死
4. 拾取器缓存画布矩形（只在 resize/scroll 时刷新），
   且只在命中目标**真正变化**时才回写响应式状态

顺带修掉了日志里那条 `onBeforeUnmount is called when there is no active component instance`
警告：`GisLayer` 是在 watch 回调（GIS 数据到达后）里注册拾取对象的，
那时已无活动组件实例，`registerPickable` 里的 `onBeforeUnmount` 既不生效又会报警告，
现在改为 `getCurrentInstance()` 判断 + 调用方自行收集 `off()`。

### 第五轮：元凶是后期管线（已用 A/B 实测确认）

前四轮都在靠现象推理，每轮只能验证一个假设，效率太低。
第五轮改成**把取证做进页面**：黑帧发生的那一刻自动快照全部状态
（见 [`useDiagnostics.js`](src/composables/useDiagnostics.js)）。

**先修了探针自身的错误。** 第一版在自己的 `rAF` 里读默认帧缓冲，
而两个 `rAF` 回调按注册顺序执行、诊断那个跑在 Tres 渲染**之前**，
加上 `preserveDrawingBuffer:false`，读到的是尚未绘制的空缓冲 ——
100% 的采样都误报为黑。采样必须由渲染函数在画完之后调用。

**修正后捕获到真实黑闪：**

```
13:29:49.937 BLACK-START sum=0        ← 纯黑 rgb(0,0,0)
13:29:49.997 BLACK-END   sum=28095    ← 恢复正常
...每隔 1~8 秒一次，占约 1.3% 的帧
```

黑帧瞬间的快照与健康帧**完全一致**：尺寸全对齐、`glLost=false`、
几何/纹理/程序数稳定（无泄漏）、守卫计数全 0。所以前几轮修的都不是它。

**A/B 对照实测，直接锁定：**

```
后期开启:  1000 帧 → 4 次黑帧  (1.20%)
后期关闭:  1751 帧 → 0 次黑帧  (0.00%)
```

黑闪由 `postprocessing` 的 `EffectComposer` 引起。据此调整：

| 改动 | 依据 |
| --- | --- |
| 渲染器 `antialias: false` | 用 composer 时场景画进它自己的 render target，根本不经过默认帧缓冲，这块 MSAA 缓冲白白分配从不生效。这是 postprocessing 的官方建议 |
| composer `multisampling: 4` → 后来改回 `0` | 当时以为要把抗锯齿挪到这里，**但这是错的**：见第七轮，multisampling>0 在 HalfFloat 目标上引入锯齿和黑块 |
| `mipmapBlur: false` | 见第六轮：开启会让整个场景全黑 |

被实测否掉的假设（记下来避免重复走）：

- `preserveDrawingBuffer: true` —— 黑帧率 1.3% → 1.56%，无效，且有性能代价，已撤销
- WebGL 上下文丢失 —— `contextLost` 全程为 0；且 three 本身已 `preventDefault` 并重建
- 显存泄漏 —— 几何 272 / 纹理 18 / 程序 22 全程稳定

### 自助验证

窗口保持前台，打开 `?diag=1`，控制台执行：

```js
await __diag.abTest()      // 自动跑「后期开/关」两段各 20 秒并对比黑帧率
```

其他命令：

```js
__diag.dump()                   // 完整日志（含每次黑帧的现场快照），并复制到剪贴板
__composer.setPostFx(false)     // 临时旁路后期 —— 已证实能消除黑闪，可作应急开关
```

右下角诊断浮层实时显示各项尺寸是否对齐、黑帧计数、GPU 资源计数，
标红即为异常，直接截图就能交出现场。

### 第六轮：mipmapBlur 会让整个场景全黑（务必别再开）

我一度以为「关闭 mipmapBlur 不是黑闪的修复项、可以开回来换取更柔和的辉光」——
**错了，而且是危险的错。** 开回 `mipmapBlur:true` 后，用户在双显示器 + 2560×1080
环境下整个 3D 场景**直接全黑**（截图为证），只剩 HUD 和标签浮在黑底上。

机理：`mipmapBlur` 的 mip 链在 `HalfFloatType` render target 上、
在部分 GPU/驱动会产出 **NaN**，而 Bloom 是**叠加**合成，NaN 一叠加就把
整幅画面污染成黑。最初报的「间歇黑闪」很可能同源 —— 偶发 NaN 就是偶发黑帧。

**定论：`mipmapBlur` 必须保持 `false`。** 关掉后辉光由 `kernelSize` 的高斯模糊
承担，稍硬一点但稳定，用户已确认观感「挺好」。当前生效的默认值（经运行时核对）：

```
Bloom  intensity 0.82 · threshold 0.30 · smoothing 0.28 · mipmapBlur OFF · LARGE
Tone   ACESFilmic · exposure 1.15
抗锯齿  渲染器 antialias false + composer multisampling 0 + SMAAEffect(HIGH)
```

### 第七轮：multisampling 引入锯齿 + 片区间黑块

上一轮我把 composer 的 `multisampling` 设成 4，想「补偿关掉的渲染器 AA」。
用户截图显示：边缘反而**发毛锯齿**，且**片区之间出现大块黑色矩形**。

核对时间线发现：用户当初认可的平滑版本，composer 用的正是 `multisampling: 0`；
是我后来改成 4 才引入这两个回归。根因是 **MSAA 作用在 `HalfFloatType`
render target 上**，在该 GPU/驱动上解析出错 —— 锯齿没消、还产生黑块。
这是一类已知的「MSAA on float target」驱动坑。

**正解：`multisampling: 0`（消除黑块），抗锯齿改用 `SMAAEffect`。**
SMAA 是后处理抗锯齿，与帧缓冲类型无关、任何 GPU 都稳定，比原来的平滑版还更好。
Effect 顺序由 postprocessing 自动编排（SMAA 会被放到合适位置）。

> 教训累加：这是第六轮。前几轮把「尺寸守卫 / composer 同步 / 样式争夺」
> 都修了（真实缺陷，保留），但用户那台机器上的黑屏根因其实是
> **`antialias` 配错 + `mipmapBlur` 的 NaN**，两者都在后期管线里。
> 若日后想调辉光，可用 `?tune=1` 实时调 intensity/threshold/exposure，
> 但**不要碰 mipmapBlur**。

调节面板（可选）：打开 `?tune=1`，右上角出现滑块 + 预设，拖动即时生效、
不重建管线，满意后「复制配置」拿到可填回代码的数值。见
[`TunePanel.vue`](src/components/ui/TunePanel.vue)。它不提供 mipmapBlur 开关，安全。

### 排查入口

浏览器控制台随时可查：

```js
window.__renderGuard    // { blockedDegenerateResizes, composerSyncs, heals, lastHeal, measure(), ensure() }
window.__viewportGuard  // { kicks, lastKick, lastReason }
window.__composer       // { buffer, drawingBuffer, inSync, mismatches }
```

判读方法：

| 症状 | 看什么 |
| --- | --- |
| 整屏黑 | `__renderGuard.heals` / `__viewportGuard.kicks` 是否在涨；`lastReason` 指出触发类型 |
| 只渲染一块、其余黑 | 先看 `canvas.style.width` 是否还是 `100%`（被写成 px 就是样式争夺）；再看 `__composer.inSync` |
| 合法 resize 失效 | `__renderGuard.blockedDegenerateResizes` 是否异常增长（不该拦的被拦了） |

一条最直接的自检（画布必须永远铺满父容器）：

```js
const c = document.querySelector('canvas')
c.style.width === '100%' && c.clientWidth === c.parentElement.clientWidth
```

---

## 高德 GIS 接入

### 真实数据 vs 推算数据

这条分界必须说清楚，免得把演示推算当成官方数据用：

| 数据 | 来源 | 可信度 |
| --- | --- | --- |
| 东昌府区行政边界 | 高德 `DistrictSearch`，实测 960 个边界点 | ✅ 官方真实数据 |
| 23 个街道/镇的中心点 | 高德 `DistrictSearch` `subdistrict:1` | ✅ 官方真实数据 |
| 地标 POI 坐标 | 高德 `PlaceSearch` | ✅ 官方真实数据 |
| **街道范围（分区面）** | **泰森多边形近似** | ⚠️ **推算，非官方边界** |

**为什么街道边界只能推算：** 实测高德 `DistrictSearch` 在 `street` 级别
**不返回 boundaries**（`rings: 0`），且所有下级的 `adcode` 都继承父级的 `371502`，
没法按 adcode 逐个再查。所以街道范围用
[`voronoi.js`](src/gis/voronoi.js) 的「区界内每个网格归属最近中心点」逼近泰森多边形，
界面上标注为「≈」并在侧栏写明，详情卡里也如实说明。

### 踩过的坑

- **街道查询会卡死**：最初按 `adcode` 逐个查下级，但 23 个下级 adcode 全是 `371502`，
  等于把父级查了 23 遍，每个 15s 超时 → 累计 345s。改成一次 `subdistrict:1` 拿全部中心点。
- **POI 只回来 3 个**：10 个 `PlaceSearch` 并发撞上高德 QPS 限制。
  改成 2 路并发 + 160ms 间隔后，稳定拿到 8~10 个。
- **地标吸附要设阈值**：POI 检索偶尔命中同名分店，偏移 >15 单位（750m）时保留手工标定坐标。

### 坐标系

高德返回 GCJ-02。整套场景只做「相对原点的平面投影」，不与其他坐标系数据混用，
所以**不转 WGS-84** —— 保持 GCJ-02 内部自洽，避免引入偏移纠正的额外误差。

投影用以光岳楼为切点的等距圆柱投影。Node 实测：`+0.01°` 经度 = 895.4m（理论 ~896m），
`+0.01°` 纬度 = 1113.2m（理论 ~1113m），往返误差 0。

### 模型范围 vs 行政范围

东昌府区实际辖域跨度约 40km，而三维城市模型只覆盖中心建成区（约 16km×16km，
`CITY.extent = 160`，1 单位 = 50m）。两者叠在一起，正好一眼看出
「模型坐落在真实区界之内」。底栏的 **⬢ GIS 全域** 按钮会把镜头拉到能看见完整区界的高度。

场景原点是**光岳楼**（GCJ-02 `115.969858, 36.444224`）。注意城市重心并不在原点上：
古城与东昌湖偏在建成区西侧，现代城区向东、向北大幅扩张，所以全城视角的注视点
落在 `(45, 0, -18)` 而不是原点 —— 以光岳楼取景会让近一半画面落在东部农田上。

### 地理骨架从哪来

早期版本的水系与路网是程序化对称布局（正方形湖、湖心居中的岛、东西向的徒骇河）。
现在整套骨架改由真实 GIS 数据推导，落在城市包 `cities/dongchangfu/geometry.json`（阶段 6 起由 `scripts/build-city.js` 生成，见下方「多城市」）：

| 要素 | 来源 | 结果 |
| --- | --- | --- |
| 东昌湖岸线 | OSM relation 2080252（`natural=water`） | 148 点外环 + 古城岛 + 7 个湖心小岛挖洞 |
| 古城岛轮廓 | 同上的 inner 环 | 1.26km × 1.20km 方岛，中心略偏光岳楼以西 |
| 京杭大运河（古运河） | OSM `小运河` + 城区段 canal | 自北向南穿城东，紧贴山陕会馆 |
| 徒骇河 | OSM `徒骇河` | **自西南向东北**掠过城区东南，姜堤乐园正在河畔 |
| 路网 | OSM 命名 way 合并 | 70 段：东昌路/兴华路/湖南路/柳园路/昌润路/中华路 + 四条外环 |
| 地标点位 | 高德 JSAPI PlaceSearch | 24 个 POI 的实测经纬度 |

处理链：`OSM(WGS-84) → GCJ-02 偏移纠正 → 以光岳楼为原点的等距圆柱投影 → ÷50 → Douglas-Peucker 抽稀`。

**校验**：光岳楼的 OSM 坐标经这条链转换后，与高德 PlaceSearch 实测值相差 **3m**，聊城站 33m ——
说明 OSM 几何与高德 POI 在同一坐标系里对得上，可以混用。

> 踩过的坑：`ShapeGeometry` 生成在 XY 平面，用 `rotateX(-90°)` 转到 XZ 时会把
> `(x, y)` 映射成 `(x, -y)`，也就是**南北翻转**。轮廓还是对称圆角矩形时完全看不出来，
> 一换成真实岸线，东昌湖就上下颠倒了。`polygonGeometry()` 里先把 z 取反再喂给 shape。

### 排查记录：画面上的 32×32 黑方块

**症状**：古城一带浮着几个纯黑小方块，随相机移动而移动。

容易误判成 README 里已记录过的那次「MSAA 在浮点目标上产生大块黑矩形」，
但那次是后期管线的锅，这次不是。真正的链路是：

```
wallGeometry() 不产出 normal 属性
  → 古城岛侧壁配的是受光的 MeshStandardMaterial
  → 着色器里 normal 为 vec3(0)，normalize(vec3(0)) = NaN
  → NaN 片元进入 Bloom
  → Bloom 先把画面降采样再模糊，一个 NaN 纹素污染整个降采样块
  → 放回全分辨率 = 一块边长 32px 的纯黑正方形
```

后期管线只是放大器。**定位手法**（可复用）：

1. 直出渲染到 `FloatType` 的 RenderTarget，`readRenderTargetPixels` 扫非有限值 —— 黑方块在 8 位缓冲里被钳成 0，只有浮点缓冲才看得见 NaN；
2. 逐个 object `visible=false` 做二分，看哪个让 NaN 归零 —— 本例先命中 `HemisphereLight`，直接指向"法线坏了"；
3. 再扫所有受光网格有没有缺法线 / 零长法线，一次命中。

**修复**：`wallGeometry()` 现在始终输出法线，并对重复点造成的零长度线段兜底
（沿用上一段的有效法线，不做除零）。同时 `data/geometry.js` 改为输出**开口环** ——
OSM 的环首尾点重复，`[...RING, RING[0]]` 会造出零长度线段和退化三角形，
是同一个坑的另一个入口。

### 建成区掩膜

东昌府区不是铺满 16km×16km 的连续城市。`URBAN_BLOBS` 用一个偏东北的主城区椭圆
加上高铁新区、侯营、许营、望岳湖四个独立组团，给建筑与人口密度乘一层掩膜 ——
否则聊城西站与主城区之间那 6km 农田会被填成连续市区，城市轮廓就糊成一整块了。

---

## 图层（15 个，三组）

### 基础底座

| 图层 | 内容 |
| --- | --- |
| 地形水系 | 东昌湖（GIS 实测岸线）、京杭大运河、徒骇河、古城护城河（基础层，不可关闭） |
| **行政区划 GIS** | 高德真实区界光墙 + 23 个街道中心点 + 泰森近似分区面 |
| 城市路网 | 真实主干道 / 外环快速路 / 次干道 + 古城四关大街 |

### 城市运行

| 图层 | 内容 |
| --- | --- |
| 建筑楼宇 | 17,765 栋建筑白模，按片区分色、按高度分色阶 |
| 交通流量 | 1,200 个车流光点沿真实路网双向行驶，按拥堵指数变速变色 |
| 文旅景区 | 光岳楼、山陕会馆、铁塔等地标模型与客流光环 |
| 公共安防 | 监控杆与覆盖视锥、古城雷达扫描、离线点位告警 |
| 能源管网 | 变电站/热电厂光柱（高度随负荷）+ 供电环网流光 |
| 生态环境 | 空气质量微站（按 AQI 分级配色）+ 大气粒子层 |
| 数据链路 | 以大数据中心为枢纽的政务专网飞线与数据包 |

### 专题分析

| 图层 | 内容 |
| --- | --- |
| **地下管线** | 给水/排水/燃气/热力/电力/通信六大管网，按 GB50289 埋深分层、横断面错开排布；开启后地面转半透明、建筑压暗、相机放开俯角 |
| **能耗综合** | 建筑改按能耗强度着色（绿→青→黄→橙→红）+ 片区能耗总量柱体（柱高=总量，柱色=强度） |
| **人口密度** | 250m 网格常住人口密度热力体，柱高与颜色双重编码 |
| **交通流动** | 8 组通勤 OD 抛物线流向，线宽/粒子数按 OD 量分级，带早晚高峰潮汐调制 |

> 「交通流量」是**路段级**，回答"哪条路堵"；「交通流动」是**组团级**，回答"人从哪来、到哪去"。

---

## 分层级显示模型

| 层级 | 范围 | 场景表现 |
| --- | --- | --- |
| **L1 全域总览** | 东昌府区建成区 | 八大片区边界光墙 + 标签，高位俯瞰、自动巡航 |
| **L2 片区详情** | 单个片区 | 相机飞入，**其余片区压暗至 18%** |
| **L3 单体详情** | 建筑 / 地标 / 管线 / 网格 | 相机贴近，选中对象描金高亮，底部详情卡 |
| **GIS 全域** | 完整行政区（±20km） | 真实区界 + 23 个街道，看模型在辖域中的位置 |

---

## 交互

| 操作 | 效果 |
| --- | --- |
| 左键拖拽 / 滚轮 / 右键 | 旋转 / 缩放 / 平移 |
| 点击片区标签、建筑、地标、管线、人口网格、OD 流线 | 逐级下钻 |
| 悬停任意对象 | 跟随鼠标的信息浮窗 |
| 左侧图层开关 | 按功能模块显隐（分三组） |
| 底栏面包屑 / 层级页签 | 逐级返回 |

---

## 数据说明

请务必留意，避免把演示数据当成真实数据使用。

**程序化生成的部分：** 建筑白模（13,037 栋，固定种子 `mulberry32`，形态每次刷新一致）、
管线走向、人口网格。片区人口/面积取自公开资料量级，不作统计口径引用。

**业务数据**（运行指标、能源站负荷、空气微站读数、监控点位在线状态、OD 流量、事件流）
已经全部改为经 DataSource 获取（见下方「数据接入层」）。在 `mock` 模式和后端 `SIMULATE=1` 时，
这些数据仍然是模拟的，顶栏的数据源标识会注明。

**竖向夸张系数**（都是可读性需要，UI 里显示的始终是真实值）：

| 常量 | 值 | 位置 | 说明 |
| --- | --- | --- | --- |
| `VE` | 2.4 | `BuildingLayer.vue` | 16km 尺度下 200m 的楼只有 4 单位高，不拉高就是一张平面图 |
| `DEPTH_EXAGGERATION` | 10 | `data/city.js` | 真实埋深 0.6~2.6m 换算后仅 0.012~0.052 单位，六种管线会糊成一条线 |
| `RADIUS_EXAGGERATION` | 4 | `data/city.js` | 同上，管径 |
| 地标体量 | 约 4~6× | `three/geo.js` | 光岳楼四重檐、铁塔十三级等形制可辨，但非测绘级 |

### 数据接入层

```
 src/data/seed.js        种子数据（前端 mock、后端初始化共用这一份）
 src/data/simulate.js    模拟器（前端 mock、后端 SIMULATE=1 共用）
 src/data/protocol.js    消息协议：snapshot / metrics / upsert / remove
 src/data-source/        mock · rest · ws 三种 DataSource，VITE_DATA_SOURCE 切换
 src/composables/useDataStore.js   全局数据单例，图层与 HUD 都从这里读
 server/                 Fastify + PostgreSQL/PostGIS，REST + WebSocket
```

- **地理骨架**（城市包 `cities/<id>/` 里的水系、路网、片区，以及由它生成的建筑）不变化，前后端都直接读取；
  **业务数据**一律经过 DataSource。
- 读数变化（负荷、AQI、在线状态）时，图层只原地修改颜色、高度和告警环，**不重建几何**；
  只有点位增删时，`CityScene` 才通过 `:key` 重建对应图层。这样高频推送不会引入新的渲染问题。
- 首屏数据在 `app.mount()` 之前加载完成，图层第一次构建时就是真实数据。
- 控制台可以用 `__data.status`、`__data.revs`、`__data.members` 排查数据链路。

### 事件处置闭环

告警（`warn` / `bad` 事件）走「待派单 → 已派单 → 处置中 → 待核查 → 已办结」五个环节，
另有无效结案、退回、驳回重办三条回退路径。状态机在 `src/data/workflow.js`，前端、后端、模拟器共用；
处置部门和时限在 `src/data/org.js`（项目定制数据，换客户时只改这里）。

- **三维标记**：「事件处置」图层用光柱和脉冲环标出所有未办结告警，颜色表示处置环节，超时的额外套一圈红色快速脉冲。
  标记用固定大小的对象池，流转时只改材质和位置，不创建或销毁网格。
- **处置中心**：点顶栏「实时告警」、事件流里的告警、底栏「⚠ 事件处置」或场景里的标记打开。
  列表按状态分页签，超时、紧急的排在前面；详情页可以派单、签收、提交、核查，并显示完整的时间线。
  选中告警后镜头自动飞到事件位置。
- **统计**：「实时告警」「超时」「事件处置率」都由事件推导，不能被外部直接改写。
- 演示模式下模拟器会自动推进没人碰过的告警；值班员一旦操作过某条告警，模拟器就不再动它。
  种子数据里有一条超时的紧急告警，保留给现场演示手动处理。

接口与字段见 [docs/API.md](docs/API.md) 第 6 节。多城市复用的分析见 [docs/REUSE.md](docs/REUSE.md)。

### 登录、角色与审计

| 角色 | 能做什么 |
| --- | --- |
| 领导 | 只读：大屏、事件、处置进度 |
| 值班员 | 派单、无效结案、核查通过、驳回重办 |
| 处置员 | 签收、退回、提交——**只限派给本部门的工单** |
| 管理员 | 用户管理、审计日志、全部工单操作 |

- 规则在 `src/data/roles.js`，前后端共用；界面只显示当前用户能做的动作（处置中心多一个「待我处理」页签），服务端再校验一遍。
- 登录凭证放在 HttpOnly Cookie 里；改口令、改角色、停用会让旧凭证立即失效，已打开的大屏被踢回登录页。
- 登录、每一次工单流转（包括被拒绝的尝试）、用户管理、后台系统写入都进审计日志，默认保留 180 天。
- 管理员在 `/admin` 配置后台里建用户、改角色、重置口令（一次性显示临时口令）、查审计。

### 配置后台 `/admin`

管理员从右上角用户菜单进入（或直接打开 `/admin`）。独立页面，不加载三维场景，普通办公电脑也能流畅使用。

- **地标点位**：增删改；在二维底图上点选位置，或输入高德经纬度；详情卡的数据项可编辑
- **片区信息**：名称、简称、面积、人口、简介、右侧栏指标（范围和颜色属于城市底座，不在这里改）
- **图层**：名称、说明、默认开启、停用（客户没有该模块时整层不显示）
- **顶部指标卡**：名称、单位、小数位、黄 / 红阈值、排序、隐藏；可以新增卡片，显示外部系统推送的任意指标

只保存与出厂值不同的部分，任何一项都能恢复默认；修改实时推送到已打开的大屏，并记入审计日志。
`city.js` 保留为默认值和兜底：数据库里没有配置、或配置接口不通时，大屏照常按它显示。规则见 [docs/API.md](docs/API.md) 第 8 节。

### AI 城市助手

底栏「✦ AI 助手」打开对话面板，用自然语言操作大屏和查数据：

- 「去古城，只看文旅和事件处置」→ 镜头飞入片区、图层切换为只看这两项
- 「南部制造区有没有超时告警，带我去看看」→ 查询告警，镜头飞到告警点并打开处置面板
- 「生成一份全域运行简报」→ 按实时指标和告警写出简报，可一键复制

用 Claude API 的 tool use 实现，四个工具：`fly_to`、`set_layers`、`query_alarms`、`generate_brief`。
**API Key 只放在服务端**（`server/.env` 里的 `ANTHROPIC_API_KEY`），前端经本平台后端转发；每次提问记审计、按人限流。
没有配置 Key（或前端 mock 模式）时为离线模式，只识别几类常用指令，演示和内网环境也能用。详见 [docs/API.md](docs/API.md) 第 9 节。

### 多城市（城市包）

城市专属的数据都在 `cities/<id>/`：`city.json`（名称、原点、片区、地标、镜头、演示数据，人工维护）+ `geometry.json`（水系、路网、区界，脚本生成）。
平台代码不认识具体城市，用环境变量选包：前端 `VITE_CITY`，后端 `CITY`，默认 `dongchangfu`。

```bash
# 生成一个新区县（没有高德 Web 服务 Key 时走 OSM；Overpass 不可用时加 --source overture）
node scripts/build-city.js --adcode 330106 --id xihu --name 西湖区 --parent 杭州市
VITE_CITY=xihu npm run dev
```

仓库里带了两个包：`dongchangfu`（东昌府区，人工精修）和 `xihu`（杭州市西湖区，脚本直接生成，用来验证）。
格式规范、生成规则和对比结果见 [docs/CITY-PACKAGE.md](docs/CITY-PACKAGE.md)、[docs/REUSE.md](docs/REUSE.md) 第七节。生成器测试：`npm run test:city`。

### 移动端巡查 H5 `/m`

手机打开 `/m`，与大屏同一套账号和工单流程：

- **工单**：处置员看本部门的待签收 / 处置中 / 待核查，签收、退回、**拍照回传**（提交办结时附现场照片和定位）；值班员还能派单、核查
- **上报**：现场发现问题，照片 + 定位（GPS 或地图选点）+ 描述 → 进入「待派单」，指挥大屏实时出现
- **弱网**：上报和回传先存进手机上的「待发送」队列，有网后自动按顺序重发，不会重复建单；后端连不上时显示上次同步的工单
- 照片在手机上压缩并压上时间、人员、坐标水印；大屏事件处置中心的时间线里能看到照片和现场定位

二维图用城市包矢量数据画（不依赖外网和瓦片）。浏览器只在 **HTTPS** 下允许定位，内网 http 访问时只能地图选点。接口见 [docs/API.md](docs/API.md) 第 13 节。

### 离线 / 内网部署与信创

运行时不依赖外网：高德和 Claude 都是可选增强，连不上时自动降级（GIS 回退城市包布局，AI 助手转离线模式）。

```bash
cp .env.example .env && scripts/offline-bundle.sh   # 在能上网的机器上打离线包（约 250 MB）
./load.sh                                           # 在内网目标机上导入并启动
```

外网依赖清单、降级行为、离线瓦片（可选）、HTTPS 与端口见 [docs/DEPLOY-OFFLINE.md](docs/DEPLOY-OFFLINE.md)；
国产 CPU（海光 / 鲲鹏 / 飞腾 / 龙芯）、麒麟 / UOS、PG 系国产数据库、国密与等保见 [docs/XINCHUANG.md](docs/XINCHUANG.md)。

后端测试：`cd server && npm test`（内存仓库）；
设置 `TEST_DATABASE_URL` 后会对 PostgreSQL 再跑一遍。**测试会清空该库，请使用单独的测试库。**

---

## 目录结构

```
src/
├── data/
│   ├── cityPackage.js           # 城市包加载（VITE_CITY / CITY）+ 补默认值
│   ├── cityFormat.js            # 城市包格式校验（平台与生成脚本共用）
│   ├── city.js                  # 通用部分：几何工具、图层目录、建筑/管线/人口/监控点位生成器
│   ├── seed.js                  # 业务数据种子（前后端共用）
│   ├── workflow.js              # 事件处置状态机（前后端共用）
│   ├── org.js                   # 处置部门、派单规则、时限（项目定制）
│   ├── roles.js                 # 角色、权限、口令策略、演示账号（前后端共用）
│   ├── siteConfig.js            # 配置后台：可配置字段、校验、默认值 + 覆盖项合并（前后端共用）
│   ├── siteDefaults.js          # 从 city.js 取出的出厂默认值
│   ├── assistant.js             # AI 助手：工具定义与执行、系统提示、离线指令解析（前后端共用）
│   ├── patrol.js                # 移动端巡查：上报记录、照片校验规则（前后端共用）
│   ├── simulate.js              # 模拟数据流（前后端共用）
│   └── protocol.js              # 数据消息协议（前后端共用）
├── data-source/                 # mock / rest / ws 三种 DataSource + 登录、配置、助手接口
├── gis/
│   ├── amap.js                  # 高德 JSAPI 加载 + DistrictSearch / PlaceSearch
│   ├── projection.js            # GCJ-02 ⇄ 场景坐标、抽稀、多边形量算
│   ├── coords.js                # WGS-84 ⇄ GCJ-02（手机定位、生成器、瓦片共用）
│   ├── tiles.js                 # 可选的内网栅格瓦片底图
│   ├── voronoi.js               # 栅格化泰森多边形近似
│   └── useGisCity.js            # GIS 状态单例（含降级逻辑）
├── composables/
│   ├── useCityStore.js          # 层级 / 图层 / 选中
│   ├── useAuth.js               # 登录会话（mock 模式下本地模拟）
│   ├── useSiteConfig.js         # 站点配置落地到 city.js 与 HUD，实时生效
│   ├── useDataStore.js          # 业务数据单例 + 数据源状态
│   ├── useIncidents.js          # 事件处置中心的界面状态
│   ├── useAssistant.js          # AI 助手对话状态，把返回的动作落到大屏
│   ├── usePicking.js            # 自建射线拾取（支持 InstancedMesh instanceId）
│   └── useLabels.js             # 三维锚点 → 屏幕坐标投影
├── three/
│   ├── shaders.js               # 建筑 / 水面 / 地面 / 流光 / 光墙 / 雷达 / 光柱材质
│   └── geo.js                   # 带状面、光墙、湖面挖洞、地标模型
├── components/
│   ├── scene/                   # 相机、拾取、后期、16 个场景组件
│   ├── auth/                    # 登录页、改口令
│   ├── admin/                   # 配置后台 /admin：配置页签、二维选点底图、用户、审计
│   ├── mobile/                  # 移动端巡查 /m：工单、上报、拍照压缩、定位、待发送队列
│   └── ui/                      # HUD
└── styles/main.css
server/                          # 数据接入后端，见 docs/API.md
├── src/                         # app（路由）/ service（写入链路）/ repo（memory · postgres）/ hub（WebSocket）
│   ├── auth/                    # 登录、会话、限流、口令哈希、审计
│   ├── amapProxy.js             # 高德安全密钥代理
│   ├── configRoutes.js          # 站点配置接口
│   ├── assistant.js             # AI 助手：转发 Claude API、跑工具循环（连不上时降级离线）
│   └── patrolRoutes.js          # 巡查上报、照片上传 / 读取
├── db/schema.sql                # PostGIS 表结构与视图
└── test/
cities/                          # 城市包，见 docs/CITY-PACKAGE.md
├── dongchangfu/                 # city.json（人工维护）+ geometry.json（脚本生成，勿手改）
└── xihu/                        # 杭州市西湖区，脚本生成的验证样例
scripts/
├── build-city.js                # 城市包生成器：adcode → 区界、水系、路网、片区、地标
├── city-builder/                # 坐标转换与投影、数据源（高德 / Overpass）、生成规则、JSON 格式化
├── overture-extract.py          # 备用数据源：从 Overture Maps 按区县范围抽取
├── offline-bundle.sh            # 离线部署包：导出镜像 + load.sh
└── test/                        # 生成器离线测试（合成夹具）
deploy/                          # Dockerfile × 2 + nginx.conf
docker-compose.yml
```

---

## 实现要点

**为什么自己写射线拾取** —— 建筑用 `InstancedMesh` 渲染，需要 `intersection.instanceId`
才能定位到具体楼栋；自建 raycaster 也便于统一节流、区分「拖拽」与「点击」（位移 > 5px 不触发）。

**为什么标签用 DOM** —— 字体清晰不受 WebGL 抗锯齿影响，层级与鼠标事件由 CSS 控制，
还能统一做背面剔除、距离淡出和 HUD 安全区裁剪（飘到侧栏底下直接隐藏，而不是被切掉一半）。

**建筑材质** —— 单个 `ShaderMaterial`，实例属性 `aHeight / aTint / aDelay / aId / aEnergy`，
一次绘制得到：底部辉光渐变、楼层横纹、竖向窗格、棱边高光、楼顶发光冠、上升扫描带、
菲涅尔轮廓、错峰生长入场、选中描金、片区压暗、能耗强度着色（`uMode`）。

**性能** —— 建筑按片区分 8 个 `InstancedMesh`；车流、监控、管线检查井、人口网格、
数据包、GIS 分区面均为 `InstancedMesh`；标签投影每 2 帧一次；悬停拾取仅在鼠标移动后触发。

---

## 技术栈

| 依赖 | 版本 |
| --- | --- |
| three | 0.185 |
| vue | 3.5 |
| @tresjs/core | 5.8 |
| @tresjs/cientos | 5.8 |
| postprocessing | 6.39（直接驱动，见黑闪修复） |
| vite | 7 |
| 高德 JSAPI | 2.0（运行时动态加载） |
