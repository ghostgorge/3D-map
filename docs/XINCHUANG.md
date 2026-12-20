# 信创适配说明

本文说明平台各组件在国产 CPU、操作系统、数据库和浏览器上的适配情况，以及需要现场确认的事项。
标注「已验证」的是在本仓库环境里实测过的；其余是根据组件依赖分析得出的结论，**项目交付前须在目标环境上实测**。

---

## 1. 平台的技术构成（决定适配难度）

| 组件 | 技术 | 适配要点 |
| --- | --- | --- |
| 前端 | Vue 3 + Three.js，构建产物是纯静态文件（HTML / JS / CSS） | 与 CPU、操作系统无关，只依赖浏览器（WebGL） |
| 后端 | Node.js 22 + Fastify，依赖全部是纯 JavaScript，**没有原生扩展**（已检查 `server/node_modules` 无 `.node` 文件） | 有 Node 22 的平台就能跑，不需要重新编译 |
| 数据库 | PostgreSQL 16 + PostGIS | 用到的 SQL 特性很少（见第 4 节），PG 系国产数据库可以替换 |
| 反向代理 | nginx | 可换成任意支持 WebSocket 的代理 / 国密网关 |
| 部署 | Docker 镜像 + compose（也可以不用容器，直接装 Node 和 nginx） | 见 [DEPLOY-OFFLINE.md](DEPLOY-OFFLINE.md) |

前端静态文件**在任意架构上构建都一样**，可以在 x86 构建机上构建，再放到国产服务器的 nginx 上。

---

## 2. CPU 与操作系统

| CPU | 架构 | 状态 | 说明 |
| --- | --- | --- | --- |
| 海光 | x86_64 | 与 Intel / AMD 相同，直接使用 | 离线包按默认方式打包 |
| 兆芯 | x86_64 | 同上 | — |
| 鲲鹏（华为） | arm64 | 基础镜像支持 | `node:22-alpine`、`nginx:1.27-alpine` 官方提供 arm64（已查验镜像清单）。`PLATFORM=linux/arm64 scripts/offline-bundle.sh` 打包 |
| 飞腾 | arm64 | 同鲲鹏 | — |
| 龙芯 | LoongArch64 | 需要换基础镜像 | Node.js 官方不发布 LoongArch 版本，Docker Hub 上的 node / nginx 镜像也没有 loong64。用龙芯社区（Loongnix）提供的 Node 22、nginx 与基础镜像重写两个 Dockerfile 的 `FROM`；后端无原生扩展，`npm ci` 后即可运行。前端在 x86 上构建好再拷过去最省事 |
| 申威 | SW64 | 需单独评估 | 依赖厂商提供的 Node 运行时 |

**数据库镜像注意**：`postgis/postgis` 官方镜像**只有 amd64**（已查验镜像清单）。arm64 可以：

- 用社区多架构镜像 `imresamu/postgis:16-3.4-alpine`（amd64 + arm64，由 PostGIS Docker 维护者之一发布），在 `.env` 里设 `DB_IMAGE=imresamu/postgis:16-3.4-alpine`；
- 或不用容器数据库，直接使用目标环境的国产数据库（第 4 节），把 `DATABASE_URL` 指过去，compose 里去掉 `db` 服务。

操作系统：银河麒麟 V10、统信 UOS 20、openEuler 22.03 等服务器版都能装 Docker（各自软件源提供 docker-ce 或 iSula/docker-engine 兼容包）。不想用容器时：装 Node 22 和 nginx，`server/` 下 `npm ci --omit=dev && node src/index.js`，nginx 配置照搬 `deploy/nginx.conf`。

---

## 3. 终端与浏览器

| 页面 | 需要 | 说明 |
| --- | --- | --- |
| 三维大屏 `/` | **WebGL 2**（Three.js r185 已不支持 WebGL 1）、独立显卡或性能足够的集显 | 关键风险点，见下 |
| 配置后台 `/admin` | 普通浏览器（SVG 二维图） | 无 GPU 要求 |
| 移动端巡查 `/m` | 手机浏览器 / 企业微信 / 钉钉 / 政务 App 内置浏览器 | 无 GPU 要求；定位需要 HTTPS |

国产桌面终端（麒麟 / UOS + 国产浏览器）的三维大屏：

- 浏览器：奇安信可信浏览器、360 安全浏览器信创版、红莲花等都是 Chromium 内核，WebGL 2 支持取决于**显卡驱动**而非浏览器。地址栏打开 `chrome://gpu`，看 WebGL2 一项是否为 Hardware accelerated。
- 显卡：国产 GPU（景嘉微、摩尔线程、芯动、格兰菲等）驱动成熟度差异大。显示 Software only 时会走 CPU 软件渲染，帧率很低，不适合大屏。指挥中心大屏建议配有成熟 Linux 驱动的独立显卡，或用 Windows / 拼接控制器单独驱动。
- 平台已有黑屏防护和诊断入口（README「排查入口」，`window.__renderGuard`），现场可据此判断是驱动问题还是平台问题。

---

## 4. 数据库：PG 系国产数据库替换

平台对数据库的要求（全部在 `server/db/schema.sql` 与 `server/src/repo/postgres.js` 里）：

| 类别 | 用到的特性 |
| --- | --- |
| 类型 | `jsonb`、`timestamptz`、`bytea`（照片）、`bigserial`、`text`、`double precision` |
| 语法 | `CREATE TABLE / INDEX IF NOT EXISTS`、`ALTER TABLE … ADD COLUMN IF NOT EXISTS`、`CREATE OR REPLACE VIEW`、`INSERT … ON CONFLICT … DO UPDATE`、`count(*) FILTER (WHERE …)`、`= ANY($1)`、部分索引（`WHERE status <> 'closed'`） |
| 函数 | `jsonb_set`、`jsonb_array_length`、`lower`、`now()` |
| PostGIS | 只用了 `geometry` 类型、GiST 空间索引、`ST_SetSRID`、`ST_GeomFromGeoJSON`。**没有用任何空间分析函数**（空间计算都在应用层），几何列是为了让 QGIS / 帆软 / Superset 能直接读 |
| 扩展 | `CREATE EXTENSION IF NOT EXISTS postgis` |
| 驱动 | node-postgres（`pg`，标准 PostgreSQL 协议） |

| 数据库 | 判断 | 需现场确认 |
| --- | --- | --- |
| 瀚高 HighGo DB（PG 内核） | 协议、语法兼容度高，提供 PostGIS 插件 | 安装 PostGIS 插件；安全版的口令策略、三权分立对建表账号的限制 |
| 人大金仓 KingbaseES（PG 兼容模式） | 以 PG 兼容模式初始化实例，协议可用 pg 驱动连接 | `jsonb`、`ON CONFLICT`、`FILTER` 在目标版本的支持情况；空间扩展（KGIS / PostGIS 兼容）是否提供 `ST_GeomFromGeoJSON` |
| openGauss / GaussDB | 协议兼容 PG，但默认认证方式（sha256）node-postgres 不支持，需改为 md5 或换驱动 | 认证方式；PostGIS 需单独编译安装；`ON CONFLICT` 等语法差异 |

确认方法：把 `DATABASE_URL` 指向目标库，在 `server/` 下跑全部测试（会清空该库，用单独的测试库）：

```bash
TEST_DATABASE_URL=postgres://user:pass@host:port/citytest npm test
```

测试覆盖建表、读写、空间列、统计、审计、配置、附件，全部通过即可认为兼容（PostgreSQL 16 + PostGIS 3.4 上 130 项全部通过）。

目标库实在没有空间扩展时，可以去掉几何列与 GiST 索引（只影响 BI 工具直连读空间数据，平台功能不受影响），这需要小幅修改 `schema.sql` 与 `postgres.js` 的写入语句，目前尚未提供开关。

---

## 5. 国密与密码应用

| 环节 | 现状 | 国密改造建议 |
| --- | --- | --- |
| 传输加密（HTTPS） | nginx 标准 TLS | 前置国密 SSL 网关或使用支持 SM2/SM3/SM4 的国密版 nginx / Tengine，平台本身不需要改动；终端使用支持国密的浏览器 |
| 口令存储 | scrypt 哈希（Node 内置 crypto） | 如测评要求 SM3：替换 `server/src/auth/password.js` 的哈希函数（需要国密算法库，例如基于 OpenSSL 3 国密 provider 或纯 JS 的 sm-crypto），保留旧哈希的验证兼容 |
| 登录凭证 | JWT（HMAC-SHA256），HttpOnly Cookie | 如要求 SM3-HMAC / SM2 签名：替换 `@fastify/jwt` 的签名算法 |
| 照片完整性 | 内容 SHA-256 作为 id | 可改为 SM3，不影响接口 |
| 数据库连接 | 明文或 TLS，取决于数据库配置 | 数据库侧开启国密 TLS |

商用密码应用安全性评估（密评）通常要求关键数据传输、存储用国密算法，建议在项目实施阶段按测评机构意见确定改造范围。

---

## 6. 等级保护（等保 2.0）相关能力

| 要求 | 平台现有能力 |
| --- | --- |
| 身份鉴别 | 账号口令登录；口令至少 8 位且含字母和数字；首次登录 / 重置后强制改口令；连续失败锁定（按 IP + 用户名限流） |
| 访问控制 | 四种角色（领导只读、值班员、处置员按部门、管理员），服务端逐个接口校验；照片只能被本人引用 |
| 安全审计 | 登录、用户管理、工单流转、巡查上报、照片上传、外部数据写入、配置修改、AI 助手提问全部记审计，默认保留 180 天（`AUDIT_RETAIN_DAYS`），管理员可查询 |
| 会话管理 | HttpOnly Cookie，默认 12 小时过期；改口令 / 改角色 / 停用后已签发凭证立即失效 |
| 数据完整性 | 工单时间线只追加；外部系统改状态时补记「外部同步」 |
| 接口安全 | 外部写入需要令牌；请求体按 JSON Schema 校验；照片按文件头校验类型、限制大小 |
| 剩余信息保护 | 未提交的照片 24 小时清理 |

需要项目补充的：双因素认证（短信 / UKey / 统一身份认证对接）、数据库与备份的加密、日志外发到日志审计系统（审计表可直接读，或增加 syslog 外发）。

---

## 7. 适配检查清单

- [ ] 目标 CPU 架构：x86 直接用离线包；arm64 用 `PLATFORM=linux/arm64` 打包并替换数据库镜像；LoongArch 换基础镜像
- [ ] 数据库：在目标库上跑一遍 `npm test`（`TEST_DATABASE_URL`）
- [ ] 大屏终端：`chrome://gpu` 中 WebGL2 为硬件加速
- [ ] HTTPS / 国密网关：手机端定位可用（`/m` 上报页能拿到 GPS）
- [ ] 内网无外网：按 [DEPLOY-OFFLINE.md](DEPLOY-OFFLINE.md) 第 1 节自查
- [ ] 测评意见：密评、等保对口令哈希、凭证签名算法的要求
