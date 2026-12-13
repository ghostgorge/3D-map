# 项目现状与更新计划

> 生成日期：2026-12-12 · 基于提交 `da7b7ef` 的代码审阅

## 一、项目里有什么

| 模块 | 位置 | 规模 | 说明 |
| --- | --- | --- | --- |
| 入口 / 外壳 | `App.vue` `main.js` | ~150 行 | TresCanvas + HUD 四周面板 + 加载屏 |
| 场景图层 | `components/scene/*` | 21 个组件 · ~2900 行 | 地面、GIS、水系、古城、路网、建筑、车流、地标、安防、能源、环境、网络、地下管线、能耗热力、人口、OD 潮汐、星空、后期 |
| HUD | `components/ui/*` | 10 个组件 · ~1100 行 | 顶栏指标、左侧图层开关、右侧统计、底栏层级导航、详情卡、悬浮提示、场景标签、诊断/调参面板 |
| 状态 | `composables/useCityStore.js` | 190 行 | 全局 reactive 单例：L1/L2/L3 层级、图层开关、选中/悬停、模拟实时数据 |
| 交互 | `usePicking.js` `useLabels.js` | ~220 行 | 自建射线拾取（支持 InstancedMesh）、三维锚点 → DOM 标签投影 |
| 渲染稳定性 | `three/renderGuard.js` `useViewportGuard.js` `useDiagnostics.js` `EffectsLayer.vue` | ~950 行 | 七轮「黑闪」排查的成果：尺寸守卫、composer 同步、黑帧取证、A/B 测试 |
| 材质 / 几何 | `three/shaders.js` `three/geo.js` | ~1100 行 | 建筑/水面/地面/流光/光墙/雷达/光柱 Shader，程序化地标模型 |
| 数据 | `data/city.js` `data/geometry.js` | ~1500 行 | 片区、地标、路网、OSM 导出的湖岸/河道；建筑、监控、管线、人口网格的确定性生成器 |
| GIS | `gis/*` | ~560 行 | 高德 JSAPI 加载、区界/街道/POI 查询、等距圆柱投影、泰森多边形近似街道范围 |

技术栈：Vue 3.5 · Three r185 · TresJS 5.8 · postprocessing 6.39 · Vite 7。纯前端，无后端、无测试、无 CI。

实测：建筑 17,765 栋（生成 ~83ms），生产构建 JS 总计 ~1.23MB（gzip ~386KB）。

## 二、本次已完成的优化

| # | 改动 | 文件 | 效果 |
| --- | --- | --- | --- |
| 1 | 车流采样改为「预计算累计弧长 + 二分查找 + 零分配」 | `three/geo.js` `TrafficLayer.vue` | 采样耗时降至约 1/8（72k 次：32.7ms → 4.2ms），每秒少分配约 7 万个临时对象；与旧实现误差 < 1e-13 |
| 2 | 车辆实例矩阵直接写数组，跳过 `Object3D.updateMatrix()` | `TrafficLayer.vue` | 每帧省 1200 次 Euler→Quaternion→compose + `atan2` |
| 3 | **Bug**：鼠标从建筑移到 HUD 面板时悬停高亮/提示框残留 | `usePicking.js` | `pointerleave` 未传 `changed=true`，`hovered` 永不清空；已修复并实测 |
| 4 | 拖拽相机时跳过悬停射线检测 | `usePicking.js` | 拖动中不再每帧遍历 1.8 万建筑实例 |
| 5 | 射线候选数组复用；光岳楼查找提到循环外 | `usePicking.js` `LandmarkLayer.vue` | 去掉逐帧分配/查找 |
| 6 | 构建拆分 vendor chunk（three / postprocessing / vendor / 业务） | `vite.config.js` | 业务代码更新后 ~1MB 依赖仍可命中浏览器缓存 |
| 7 | 补齐 `.gitignore` 与 `.env.example` | 根目录 | README 引用了这两个文件但仓库里不存在；之前 `node_modules`/`.env` 有被误提交的风险 |
| 8 | 注释里建筑数「约 4 万」更正为实测 1.8 万 | `BuildingLayer.vue` | — |

## 三、发现但未改动的问题

- ~~`package-lock.json` 锁定在 `registry.npmmirror.com`~~ —— 已改为官方源地址（见阶段 1）
- **高德安全密钥前端明文下发**：README 已提示，生产需切代理模式。
- ~~加载进度条是假的~~ —— 已改为真实阶段（见阶段 3）
- **「实时」数据默认仍为前端模拟** —— 已抽出数据源接口，待后端按 `docs/DATA_API.md` 实现；顶栏徽标会如实标明
- ~~建筑悬停高亮复用 `uSelected`~~ —— 已修复
- ~~图层 `v-if` 切换会整组销毁重建~~ —— 已解决（见阶段 2）
- **无移动端适配**：侧栏宽度写死（296–366px）。

## 四、下一步更新计划

### 阶段 1 · 工程化底座 ✅ 已完成

| 项 | 结果 |
| --- | --- |
| 换行符 | 10 个文件是 CRLF、其余 LF（`geo.js` 混用），统一为 LF 并用 `.gitattributes` 固定 |
| lock 文件 | `resolved` 改指 `registry.npmjs.org`。npm 默认 `replace-registry-host=npmjs` 会把它替换成用户自己配置的镜像，国内外都能装；integrity 哈希两边一致 |
| Prettier | 配置贴合原有风格，一次性格式化（`.git-blame-ignore-revs` 已登记）；`geometry.js` 与 Markdown 排除 |
| ESLint | flat config + `eslint-plugin-vue`，零警告；顺手清掉 6 处未用导入与死函数 `buildCameraPole` |
| 单元测试 | Vitest 40 例：投影 / 泰森分区 / 折线采样 / 城市数据不变量 / 层级导航；已用故意注入的 bug 验证测试会失败 |
| 冒烟测试 | `scripts/smoke.mjs`：真实 Chromium + SwiftShader，复用页面自带的 `?diag=1` 黑帧探针，检查报错、画布尺寸、composer 同步、黑帧率 |
| CI | GitHub Actions：`npm ci` → lint → format → test → build → smoke |

### 阶段 2 · 性能 ✅ 主要项已完成

动手前先量，按实测结果取舍：

| 项 | 实测 | 处理 |
| --- | --- | --- |
| 图层开关销毁重建 | 关掉建筑图层，着色器程序 22 → 21，重开要重新编译 | ✅ `LayerSlot`：首次打开才创建，之后只切 `visible`；隐藏时逐帧回调跳过、不可拾取。开关 3 次程序数 / 几何数恒定 |
| **安防图层内存泄漏**（新发现） | 每开关一次泄漏 14 个几何体，持续累积 | ✅ 补齐释放 |
| 建筑拾取 | 原生 0.514 ms/次 | ✅ 预计算实例包围球粗筛：0.033 ms/次（约 15×），命中结果与原生逐项一致（有测试） |
| 车流 GPU 化 | 采样优化后 1200 辆车约 0.07 ms/帧 | ⏸ 收益太小，不做 |
| 建筑生成挪进 Worker | `generateBuildings` 83 ms，只在启动时跑一次（有缓存），且处在加载屏期间 | ⏸ 收益有限，暂缓 |
| 高德 JSAPI 懒加载 | 已是运行时 `<script>` 动态注入 | — 本来就已满足 |
| 自适应画质 | 需要在真实低端 GPU 上调参，容器里的软件渲染无法代表 | ⏳ 待有目标设备时做 |

### 阶段 3 · 数据接入 ✅ 前端部分已完成

| 项 | 结果 |
| --- | --- |
| 数据源接口 | `src/data/sources/`：`mock`（默认）/ `http` 轮询 / `ws` 推送，`.env` 切换；原先散在 store 与 RightPanel 里的模拟逻辑迁入 `mock.js` |
| 入库校验 | `schema.js`：只收已知字段、有限数值、合理范围；事件文本截断、级别白名单 |
| 断线处理 | HTTP 失败指数退避（最长 30s），WS 断线指数退避重连；断开时保留最后的值 |
| 数据状态徽标 | 顶栏如实显示 模拟数据 / 连接中 / 实时 / 数据断开 |
| 真实加载进度 | `useBoot.js`：应用 → 渲染器 → 场景 → 着色器 → 首帧，按真实阶段推进；控制台输出各阶段耗时；15s 兜底放行 |
| 着色器预编译 | 支持 `KHR_parallel_shader_compile` 时用 `compileAsync` 后台并行编译 |
| 协议文档 / 参考后端 | `docs/DATA_API.md`、`npm run api:mock`；已端到端验证：实时 → 停后端 → 数据断开且保留旧值 |
| 悬停高亮 | 独立 `uHovered` 通道，选中一栋后悬停其他楼仍有高亮 |

**仍需后端配合：**
1. 按 `docs/DATA_API.md` 实现真实接口
2. 高德代理服务（Node/Nginx 反代），前端不再持有安全密钥
3. 建筑数据可选接入 OSM building footprints，替换程序化生成

### 阶段 4 · 功能（按需）

1. 独立悬停高亮通道（`uHovered`），与选中描金并存
2. URL 状态同步（层级、片区、图层），支持分享视角链接
3. 时间轴回放：日/夜、交通潮汐、能耗 24h 曲线联动
4. 告警事件联动：事件流点击 → 相机飞到位置 + 闪烁定位
5. 响应式 HUD：窄屏折叠侧栏，触控手势
6. 逐步迁移 TypeScript（先从 `composables/`、`gis/` 开始）
