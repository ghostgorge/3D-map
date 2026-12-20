# 离线 / 内网部署方案

适用场景：政务外网、电子政务内网、指挥中心专网等**运行时不能访问互联网**的环境。

结论先行：**平台运行时不依赖任何外网服务**。三维底座、配置后台和移动端的二维图都由城市包的矢量数据绘制，构建时打包进前端；外网只是几项可选增强（高德 GIS、Claude AI 助手），连不上时自动降级。需要外网的只有**构建**这一步，用离线包解决。

---

## 1. 外网依赖清单

| 环节 | 访问的外部地址 | 是否必需 | 没有外网时 |
| --- | --- | --- | --- |
| 构建前端、后端镜像 | npm 仓库（默认 registry.npmmirror.com）、Docker Hub（node / nginx / postgis 基础镜像） | 构建时必需 | 在能上网的机器上打离线包（第 3 节），内网只做导入 |
| 三维底座、二维图 | 无（城市包 `cities/<id>/` 随前端打包） | — | 不受影响 |
| 字体、图标、脚本 | 无（只用系统字体，没有 CDN 引用） | — | 不受影响 |
| 高德 JSAPI（真实区界、街道中心、POI 校准） | `webapi.amap.com`，后端代理转发到高德 | 可选 | 不配 `VITE_AMAP_KEY` 就不会发请求；配了但连不上，12 秒超时后回退到城市包数据，界面标注「已回退内置布局」 |
| AI 城市助手 | Claude API（`api.anthropic.com`） | 可选 | 不配 `ANTHROPIC_API_KEY` = 离线模式（关键词指令）。配了但连不上 / 繁忙 / 故障时，**自动降级**为离线模式并在回复里注明（`ASSISTANT_FALLBACK=1`，默认开） |
| 城市包生成器 `scripts/build-city.js` | 高德 Web 服务、Overpass、Overture | 仅生成新城市时 | 在外网机器上生成好 `cities/<id>/` 再拷进来；平台运行时不再需要 |

自查方法：

```bash
# 前端产物里不应出现除高德以外的外部地址
npx vite build && grep -rhoE "https?://[a-zA-Z0-9.-]+" dist/ | sort -u
```

---

## 2. 降级行为一览

| 故障 | 表现 | 恢复 |
| --- | --- | --- |
| 后端连不上（大屏） | 用内置种子数据先画出来，顶栏标红「离线」（`VITE_DATA_FALLBACK=seed`；设为 `none` 则显示空白） | 数据源自动重连，连上后整体替换 |
| 后端连不上（移动端） | 显示**上次同步到本机**的工单（不会显示演示数据）；新的上报和回传进入「待发送」队列 | 网络恢复后自动按顺序发送，照片已传成功的不重传 |
| 手机信号差 / 断网 | 「待发送」队列存在 localStorage，关掉页面也不丢；照片太多存不下时提示「请勿关闭页面」 | 联网事件 + 每 10 秒重试，退避最长 60 秒 |
| 高德不可用 | GIS 图层用城市包内置布局 | 刷新页面重试 |
| Claude API 不可用 | 助手改用离线模式：飞到地标 / 片区、开关图层、查告警、生成简报（按模板拼写）照常可用；开放式问答不支持 | 下一句自动重试在线模式 |
| WebSocket 被网关拦截 | 前端构建时改用 `VITE_DATA_SOURCE=rest`（定时轮询） | — |

---

## 3. 离线安装包

在**能上网**的构建机上：

```bash
cp .env.example .env          # 按目标环境填写（见下方注意事项）
scripts/offline-bundle.sh     # 产出 offline-bundle/city-platform-<版本>-<架构>/
```

产物（约 250 MB）：

```
images.tar.gz        web / server / db 三个镜像
docker-compose.yml   与仓库一致（镜像名固定，目标机不会尝试构建）
.env.example
load.sh              目标机执行
SHA256SUMS           拷贝后校验完整性
```

拷到内网目标机（需已安装 Docker 与 compose 插件）：

```bash
sha256sum -c SHA256SUMS
cp .env.example .env          # 填写 INGEST_TOKEN、JWT_SECRET、ADMIN_PASSWORD 等
./load.sh                     # docker load + docker compose up -d --no-build
```

注意事项：

- 前端的 `VITE_*` 参数（城市包 `CITY`、瓦片地址、高德 Key、数据源模式）**在构建时写进 web 镜像**，打包前就要在 `.env` 里填好目标环境的值；后端参数（口令、令牌、数据库）在目标机的 `.env` 里填，随时可改。
- 升级：在构建机重新打包，目标机再执行一次 `load.sh`。数据在 `pgdata` 卷里，不受影响；表结构迁移在服务启动时自动执行。
- 鲲鹏 / 飞腾等 arm64 服务器：`PLATFORM=linux/arm64 scripts/offline-bundle.sh`（需要 buildx + qemu，或直接在 arm64 机器上打包），数据库镜像见 [XINCHUANG.md](XINCHUANG.md)。
- 镜像已在 CI 构建好时：`SKIP_BUILD=1 scripts/offline-bundle.sh` 只做导出。

已实测：打包 → 删除本机镜像 → `load.sh` 导入启动 → 三个容器健康，大屏、`/admin`、`/m` 可访问，手机端上传照片（原图 4.4 MB，压缩后 848 KB）正常经 nginx 转发入库。

---

## 4. 离线瓦片（可选）

平台**不需要**瓦片：区界、水系、路网、片区、地标都在城市包里，是矢量数据。客户要求叠加影像或电子地图时：

1. 准备瓦片。来源须有合法授权：自有测绘成果、天地图（按其服务协议申请）、市级时空大数据平台等。**不要批量抓取高德 / 百度等商业地图的瓦片**，违反其服务条款。
2. 切成标准 XYZ 目录（`{z}/{x}/{y}.png`），常用工具：`gdal2tiles.py --xyz`（GeoTIFF 影像）、`mb-util`（MBTiles 转目录）。一个区县 10–18 级约几百 MB 到几 GB。
3. 放到内网静态服务，例如在 `deploy/nginx.conf` 加：
   ```nginx
   location /tiles/ { alias /data/tiles/; expires 30d; }
   ```
   （compose 里给 web 服务挂载 `/data/tiles` 目录。）
4. 构建前端时配置：

| 变量 | 示例 | 说明 |
| --- | --- | --- |
| `VITE_TILE_URL` | `/tiles/{z}/{x}/{y}.png` | 模板，支持 `{s}`（a/b/c 轮换）、`{-y}`（TMS） |
| `VITE_TILE_CRS` | `wgs84` | 瓦片坐标系：`gcj02`（高德系）或 `wgs84`（天地图 / CGCS2000，平台自动换算偏移） |
| `VITE_TILE_ZOOM` | `10-18` | 可用层级 |
| `VITE_TILE_OPACITY` | `0.55` | 压在矢量图层下面的透明度 |

目前瓦片叠加在**二维图**（配置后台选点、移动端定位 / 工单位置）上；三维大屏的地面仍是城市包程序化生成的风格化底座，这是设计取舍（大屏风格统一、显存可控）。实现见 `src/gis/tiles.js`。

政务内网有**私有化部署的高德**时，`VITE_AMAP_JSAPI_URL` 指向内网 JSAPI 地址，`VITE_AMAP_KEY` 填内网分配的 Key 即可，其余不变。

---

## 5. HTTPS（移动端定位必需）

浏览器只允许 **HTTPS 页面**（或 localhost）调用定位接口。内网用 http 访问时，移动端会提示「当前不是 HTTPS 访问，请在地图上手动选点」，拍照、上报、回传仍然可用，但没有 GPS 位置。

内网证书的做法：

- 单位已有内网 CA：签发服务器证书，手机安装单位根证书（企业微信 / 钉钉 / 政务 App 的内置浏览器通常跟随系统证书）。
- 要求国密：前面放支持 SM2 证书的网关（国密版 nginx / Tengine 或单位的国密 SSL 网关），再转发给本平台的 http 端口；终端需使用支持国密的浏览器。见 [XINCHUANG.md](XINCHUANG.md)。

nginx 配置示例（替换 `deploy/nginx.conf` 的 `listen 80;`）：

```nginx
listen 443 ssl;
ssl_certificate     /etc/nginx/certs/server.crt;
ssl_certificate_key /etc/nginx/certs/server.key;
ssl_protocols TLSv1.2 TLSv1.3;
```

后端在 nginx 之后已设 `TRUST_PROXY=1`，HTTPS 访问时登录 Cookie 会自动加 `Secure`。

---

## 6. 网络与端口

| 方向 | 端口 | 说明 |
| --- | --- | --- |
| 终端 → web | 80 / 443（compose 默认映射 8080） | 大屏、`/admin`、`/m`、`/api`（含 WebSocket） |
| 外部业务系统 → web | 同上 | ingest 写接口，`Authorization: Bearer <INGEST_TOKEN>` |
| web → server | 3100（容器内网） | 不对外暴露 |
| server → db | 5432（容器内网） | 不对外暴露 |
| server → 互联网 | 443 | 仅在启用 Claude 助手 / 高德代理时；可以完全不放通 |

nginx 已对 `/api/v1/attachments` 放宽到 4 MB（照片上传），其余接口沿用默认 1 MB。中间若还有网关 / WAF，要同样放行这个大小，并允许 WebSocket 升级（`/api/v1/stream`）。

---

## 7. 移动端接入

- 地址：`https://<平台地址>/m`，与大屏同一套账号、同一个后端。
- 处置员看本部门的「待签收 / 处置中 / 待核查」；值班员、管理员看全部未办结的工单，可派单、核查；领导账号只读。
- 可直接在手机浏览器打开，也可配置为企业微信 / 钉钉 / 政务 App 的应用主页（H5 应用）。单点登录对接属于后续工作，目前用平台账号登录。
- 照片在手机上压缩（长边 1600 像素 JPEG，通常 200–900 KB），压上时间、人员、坐标水印；服务端按文件头校验类型，单张上限 2 MB，内容哈希去重。未提交的照片 24 小时后自动清理。
- 接口见 [API.md](API.md) 第 13 节。
