# 城市包格式规范（format 1）

平台内核（`src/`、`server/`）不认识任何具体城市，只通过**城市包**认识城市。一个城市包是 `cities/<id>/` 下的两个文件：

| 文件 | 谁来写 | 内容 |
| --- | --- | --- |
| `city.json` | 脚本生成初稿，之后**人工维护** | 名称、品牌文字、原点、镜头、片区、地标、建成区范围、演示数据、图层说明 |
| `geometry.json` | `scripts/build-city.js` 生成，**不手改** | 水面（带岛）、河道、路网、行政区界 |
| `.cache/` | 脚本自动写，已 gitignore | 高德 / OSM / Overture 原始响应，用于离线重建 |

选哪个城市：前端构建时 `VITE_CITY=<id>`，后端运行时 `CITY=<id>`，两者必须一致，默认 `dongchangfu`。
加载与校验在 `src/data/cityPackage.js`（格式校验 `src/data/cityFormat.js`），不合格的包会在启动时报出**全部**问题，而不是渲染到一半出错。

坐标约定：经纬度一律 GCJ-02（高德坐标）；场景坐标 `[x, z]` 以 `origin` 为原点做等距圆柱投影、除以 `metersPerUnit`，**x 向东、z 向南**（-z 为正北）。

---

## 1. 新增一个城市

```bash
# 有高德「Web 服务」Key 时，区界 / 街道 / POI 走高德（名称最准）
AMAP_WEB_KEY=xxxx node scripts/build-city.js --adcode 330106 --id xihu

# 没有 Key：全部走 OSM（Overpass），按名称找行政区，同名用 --parent 消歧
node scripts/build-city.js --adcode 330106 --id xihu --name 西湖区 --parent 杭州市

# Overpass 不可用（被墙 / 维护中）：改从 Overture Maps 抽取（AWS S3 上的 OSM 衍生数据，需要 pip install pyarrow requests）
node scripts/build-city.js --adcode 330106 --id xihu --name 西湖区 --parent 杭州市 --source overture

# 预览
VITE_CITY=xihu npm run dev          # 后端：CITY=xihu node src/index.js
```

之后的工作都在 `city.json` 里：改片区名称和简介、补充地标的简介与数据项、调整镜头、给 hero 地标挑专门模型。
**加一个城市不需要改 `src/` 或 `server/` 的任何代码** —— 如果需要，说明还有耦合没拆干净，应该修内核而不是在包里打补丁。

重新生成：再跑一次同样的命令。`geometry.json` 会被覆盖；`city.json` 已存在时不覆盖（新初稿写到 `.cache/city.draft.json` 供对照），并且 geometry 按已有 `city.json` 的 `origin` 投影，人工调过的点位不会错位。`--offline` 只用缓存重建，`--refresh` 强制重新下载。

---

## 2. city.json

```jsonc
{
  "format": 1,
  "id": "dongchangfu",                // 与目录名一致：小写字母、数字、连字符
  "name": "东昌府区",
  "city": "聊城市",                   // 上级市（助手提示词、地名前缀识别用）
  "province": "山东省",
  "adcode": "371502",                 // 高德行政区编码，GIS 图层按它取区界与街道
  "brand": {
    "title": "聊城 · 东昌府区智慧城市三维可视化平台",   // 大屏标题、浏览器标题、后台标题
    "short": "聊城 · 东昌府区",                       // 登录页、启动页
    "en": "LIAOCHENG DONGCHANGFU DISTRICT · CITY DIGITAL TWIN"
  },
  "origin": { "lng": 115.969858, "lat": 36.444224 }, // 场景原点（GCJ-02），通常是 hero 地标
  "metersPerUnit": 50,
  "extent": 160,                      // 场景半径（单位），建筑 / 人口 / 监控点只在 ±extent 内生成
  "urbanRadius": 110,                 // GIS 图层里离原点多近的街道算「城区」、可以下钻
  "camera": {
    "home":     { "pos": [45, 200, 285], "target": [45, 0, -18] },   // 全城视角
    "overview": { "pos": [-10, 700, 860], "target": [-10, 0, -55] }  // GIS 全域视角，要装下整个行政区
  },
  "layerText": { "terrain": "东昌湖真实岸线、京杭大运河…" },          // 覆盖图层面板里的说明文字（可选）
  "districts": [ … ],
  "landmarks": [ … ],
  "urbanBlobs": [ … ],
  "extraRoads": [ … ],                // 可选：真实路网之外补画的街道
  "art": { "ancientCity": { "island": "ancient", "center": [-0.63, -0.06] } },  // 可选：城市专属的艺术化图层
  "demo": { "energyNodes": [], "envStations": [], "flylines": [], "odFlows": [], "events": [] }
}
```

### 片区 districts

数组顺序就是**归属优先级**：坐标落在多个片区的外接框里时归第一个。所以小片区要排在前面。

| 字段 | 说明 |
| --- | --- |
| `id` `name` `short` | `short` 用于标签和图例，4–6 个字 |
| `color` `accent` | `#rrggbb` |
| `center` `[x, z]`、`bounds` `{minX,maxX,minZ,maxZ}`、`focus` `{pos,target}` | 中心、外接框、下钻时的镜头 |
| `style` | `heritage` `resort` `cbd` `commercial` `campus` `hub` `industrial`：决定建筑步长与体量 |
| `heightRange` `[低, 高]`、`density` 0–1 | 建筑高度区间与密度 |
| `popBase` | 人口热力的基准密度（人 / km²），默认 5000 |
| `exclusiveArea` | 可选，一个岛屿 id：本片区的建筑只能落在这个岛上，其他片区不能落在上面（东昌府区古城） |
| `aliases` | 可选，AI 助手离线模式认的口头叫法，如 `["古城"]` |
| `area` `population` `intro` `metrics` | 详情卡展示，可在配置后台改 |

### 地标 landmarks

| 字段 | 说明 |
| --- | --- |
| `id` `name` `en` `tag` `desc` `metrics` | 展示用，可在配置后台改 |
| `layer` | `tourism` `buildings` `traffic` `network`：随哪个图层显隐 |
| `pos` `[x, z]`、`height` | 位置与模型高度 |
| `district` | 所属片区 id，缺省时按 `pos` 推算 |
| `amapQuery` | 可选，高德检索关键字：接入高德后按它把地标吸附到真实坐标（偏移 < 750 m 才吸附） |
| `model` | 可选，专门的程序化模型：`guangyue-tower` `iron-pagoda` `guild-hall` `pearl-theatre`；缺省为通用塔楼 |
| `hero` | 可选，**最多一个**：场景锚点，始终显示、远距离可见、缓慢摆动，助手的第一条推荐问法也用它 |

`amapQuery` 必须能唯一命中地标本体。东昌府区踩过的坑：「聊城铁塔」首条命中「铁塔商城」，离宋代铁塔 325 m，在吸附阈值内会被静默拉过去，所以写「聊城市铁塔文化博物馆」；「聊城大学」命中东校区，西校区必须写全名。没有公开 POI 的演示节点（如数据中心）不写 `amapQuery`。

### 建成区 urbanBlobs

`{ name, x, z, rx, rz, w }` 轴对齐椭圆，`w` 是权重 0–1。建筑与人口密度都乘上这个掩膜（中心 70% 半径内满权重、向外线性衰减），城市轮廓才不会糊成一整块。

### 演示数据 demo

演示 / 模拟模式用的种子数据，接入真实数据源后被实时数据替换：
`metrics`（可选，覆盖顶栏指标的初值，如 `{ "population": 128.4, "vehicles": 21860 }`，键见 `src/data/seed.js` 的 `seedMetrics`）、
`energyNodes {name,pos,load,cap}`、`envStations {name,pos,aqi,pm25}`、`flylines {from,to,label}`、`odFlows {from,to,label,volume}`、
`events {level: info|warn|bad, source, text, pos}`（`source` 取值见 `src/data/org.js` 的 `SOURCE_NAMES`）。

---

## 3. geometry.json

```jsonc
{
  "format": 1,
  "source": { "note": "生成方式与数据来源", "osm": "© OpenStreetMap contributors, ODbL" },
  "water": {
    "areas":   [{ "id": "dongchanghu", "name": "东昌湖", "ring": [[x,z], …], "islands": ["ancient", "islet-1"] }],
    "islands": [{ "id": "ancient", "name": "古城岛", "ring": [[x,z], …], "outline": "moat", "raise": 0.34 }],
    "rivers":  [{ "id": "canal", "name": "京杭大运河", "width": 2.2, "pts": [[x,z], …],
                  "palette": { "deep": "#04202e", "shallow": "#0d7a9c", "glow": "#5fe8ff" } }]
  },
  "roads": [{ "id": "ring-n", "name": "北外环路", "cls": "ring", "w": 2.8, "pts": [[x,z], …] }],
  "boundary": [[[x,z], …]]   // 可选：行政区界，可以是多个环
}
```

- 水面 `areas` 挖掉 `islands` 里列出的岛；岛的 `outline`：`moat` 画金色护城河光带，`islet` 画淡绿轮廓；`raise` 是台地标高，落在岛上的地标跟着抬高。
- 路网 `cls`：`ring` 快速路 / 外环、`arterial` 主干道、`secondary` 次干道、`gate` 历史街巷。
- 文件用「一条线一行」的格式写（`scripts/city-builder/format.js`），重新生成后 `git diff` 能看出是哪条路、哪片水变了。

---

## 4. 生成规则（scripts/build-city.js）

代码在 `scripts/city-builder/`，`build.js` 是纯函数（同样的输入逐字节相同的输出），有离线夹具测试：`npm run test:city`。

| 步骤 | 规则 |
| --- | --- |
| 坐标 | OSM / Overture 是 WGS-84，先转 GCJ-02，与高德和平台一致；投影公式与 `src/gis/projection.js` 逐字一致（有测试） |
| 建成区 | 200 m 栅格：落在居住 / 商业 / 工业用地内记 1 分，tertiary 以上道路每 400 m 记 1 分，≥ 1 分且在区界内即建成；闭运算补缺口；8 邻域连通成组团 |
| 原点 | 主城区里得分最高的景点（有 wikidata / 文保标记加分），即 hero 地标；没有就用主城区重心；`--origin lng,lat` 可手工指定 |
| 场景范围 | 主城区 95% 格子到原点距离 × 1.15，限制在 60–240 单位 |
| 片区 | 主城区 k-means 分成 3–7 个（约每 12 km² 一个），加上 ≥ 2.5 km² 的卫星组团；风格按规则各取一次：离原点最近的是老城商务（commercial），工业用地 > 35% 是产业园区，有火车站的是枢纽，有大学的是科教，水面 > 12% 是滨水，其余为新城（cbd）；名称取片区内最近的街道 / 乡镇名，没有就用方位 |
| 水系 | 水面 ≥ 0.02 km²、取最大的 14 片，内环 ≥ 2000 m² 成为岛；河道按名称串链、裁到场景范围，已画成水面的宽河道不再重复画中线 |
| 路网 | motorway / trunk → ring，primary → arterial，secondary → secondary；同名路串链，双向分幅的两条只留一条；各级按长度取前 30 / 45 / 35 条 |
| 地标 | 景点 / 博物馆 / 文保 / 公园 → tourism，政府 / 医院 / 高校 / 商场 → buildings，火车站 / 客运站 → traffic，各级限额 8 / 8 / 3，间距 ≥ 125 m；外加一个演示用的「城市大数据中心」 |
| 演示数据 | 35 kV 以上的真实变电站优先；环境站每片区一个；16 条事件沿用东昌府区模板的来源 / 等级分布，路名、地标名、片区名换成本城市真实的 |

生成的 `city.json` 是**初稿**：片区简介与指标、地标的数据项都是模板值，交付前要人工过一遍。

## 5. 数据来源与许可

- OpenStreetMap：© OpenStreetMap contributors，ODbL。生成的 `geometry.json` 属于衍生数据库，对外分发时需保留署名（`source.osm`）。
- Overture Maps（`--source overture`）：水系、用地、路网、行政区来自 OSM（ODbL）；POI 来自 Meta / Microsoft 等（CDLA Permissive 2.0）。
- 高德 Web 服务：受高德开放平台服务条款约束，原始响应只缓存在本地 `.cache/`，不入库。
