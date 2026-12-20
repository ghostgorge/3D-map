# 数据接入 API（v1）

本文档是三维平台与外部系统之间的接口约定。对接方（物联网平台、视频平台、12345 热线、环保监测系统等）
按本文档**把数据推送给后端**，前端大屏会实时更新，不需要改前端代码。

- 基础路径：`/api/v1`
- 数据格式：JSON，UTF-8
- 时间：ISO 8601，UTC（如 `2026-12-20T08:00:00.000Z`）
- 实现：`server/`（Fastify + PostgreSQL/PostGIS），契约测试见 `server/test/api.test.js`、`server/test/auth.test.js`

---

## 1. 架构

```
 外部系统 ──PUT/PATCH──▶ server ──写入──▶ PostgreSQL / PostGIS
                          │
                          └──WebSocket 推送──▶ 浏览器（大屏）
```

前端通过 `VITE_DATA_SOURCE` 选择数据源：

| 值 | 说明 | 适用场景 |
| --- | --- | --- |
| `mock` | 浏览器内模拟，不连后端（默认） | 单机演示、开发 |
| `rest` | 每 `VITE_POLL_MS` 毫秒拉一次快照 | 网关不放行 WebSocket 的内网 |
| `ws` | REST 首屏 + WebSocket 实时推送 | **正式环境推荐** |

后端连不上时，顶栏右上角的数据源标识会变红（「离线 · 兜底数据」），不会把旧数据冒充成实时数据。

---

## 2. 坐标

每条带位置的记录都有两种坐标，**写入时给其中一种即可**，服务端会补上另一种：

| 字段 | 含义 |
| --- | --- |
| `lnglat` | `[经度, 纬度]`，**高德 GCJ-02** 坐标系。对接方一般给这个 |
| `pos` | `[x, z]` 场景坐标，原点为光岳楼，1 单位 = 50 米，+x 朝东、+z 朝南 |

> ⚠️ 坐标系是 **GCJ-02，不是 WGS-84**。GPS 设备、OSM、天地图给的是 WGS-84，要先纠偏再推送，否则会偏移 300～500 米。
> 数据库 `geom` 列的 SRID 标为 4326，但存的也是 GCJ-02 坐标。

---

## 3. 鉴权

两类调用方，两种凭证：

| 调用方 | 凭证 | 能做什么 |
| --- | --- | --- |
| **人**（浏览器里的领导、值班员、处置员、管理员） | 登录后的 HttpOnly Cookie，见第 7 节 | 读接口、实时推送；按角色流转工单；管理员管用户、看审计 |
| **后台系统**（物联网平台、12345 等） | `Authorization: Bearer <INGEST_TOKEN>` | 写接口（推数据）；工单流转（全部动作） |

- **读接口**和 **WebSocket**：需要登录（`401`）。只在内网展示终端上可以设 `PUBLIC_READ=1` 免登录只读。
- **写接口**（`PUT` / `PATCH` / `DELETE`）：请求头必须带
  ```
  Authorization: Bearer <INGEST_TOKEN>
  ```
  令牌在服务端环境变量 `INGEST_TOKEN` 里配置。**没有配置时写接口全部返回 503**，防止未设令牌就上线。

| 状态码 | 含义 |
| --- | --- |
| 400 | 请求体校验失败，`message` 说明哪个字段不对 |
| 401 | 令牌缺失或错误；读接口未登录 / 登录已失效 |
| 403 | 已登录但角色不允许（`forbidden`），或必须先修改初始口令（`must_change_password`） |
| 404 | 记录不存在 |
| 503 | 服务端未配置 `INGEST_TOKEN`，写接口已关闭 |

---

## 4. 集合

一共五个集合。所有集合都允许带**扩展字段**（如 `vendor`、`deviceSn`），服务端原样保存、原样返回。

### `energy` 能源站点

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✅ | 唯一标识，只能用字母、数字和 `_ . : -` |
| `name` | string | ✅ | 站点名称 |
| `load` | number | ✅ | 负荷率，%（0～150）。>65 显示黄色，>80 显示红色「重载」 |
| `cap` | string | | 容量描述，如 `220 kV` |
| `lnglat` / `pos` | [number, number] | 二选一 | 位置 |

### `env` 空气质量微站

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✅ | |
| `name` | string | ✅ | |
| `aqi` | number | ✅ | 按 50 / 100 / 150 分档着色 |
| `pm25` | number | | μg/m³ |
| `lnglat` / `pos` | [number, number] | 二选一 | |

### `cameras` 视频监控点位

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✅ | 如 `LC-0001` |
| `online` | boolean | ✅ | 离线点位显示红色并带告警脉冲环 |
| `name` | string | | 不填时为 `监控点位 <id>` |
| `type` | string | | `枪机` / `球机` |
| `road` | string | | 所在道路 |
| `yaw` | number | | 朝向，弧度 |
| `lnglat` / `pos` | [number, number] | 二选一 | |

### `od` 通勤 OD 流向

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✅ | |
| `label` | string | ✅ | 如 `北部新区 → 东部新城` |
| `volume` | number | ✅ | 日均出行量，万人次 |
| `from` / `fromLnglat` | [number, number] | 二选一 | 起点 |
| `to` / `toLnglat` | [number, number] | 二选一 | 终点 |

### `events` 事件 / 告警

`level` 为 `info` 的是运行动态，只进事件流；`warn` / `bad` 是**告警**，会进入处置流程（见第 6 节）。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✅ | 建议用来源系统的工单号，重复推送同一 id 等于更新 |
| `level` | `info` \| `warn` \| `bad` | ✅ | `bad` = 紧急（时限 2 小时），`warn` = 一般（24 小时） |
| `text` | string | ✅ | ≤ 500 字 |
| `time` | string | | 上报时间，不填为服务端收到的时间 |
| `status` | 见第 6 节 | | 不填时告警为 `reported`（待派单），`info` 为 `closed`。阶段 1 的 `open` 仍可用，等同 `reported` |
| `source` | string | | 来源系统，不填为 `external`。决定派单时预选的部门 |
| `lnglat` / `pos` | [number, number] | | 有位置的告警会在三维场景里标点，点击可进入工单 |
| `dept` | string | 只读* | 处置部门 id，派单时写入 |
| `deadline` | string | 只读* | 处置时限，按 `level` 自动计算 |
| `history` | array | 只读* | 处置时间线：`[{ at, action, from, to, actor, actorId?, role?, dept?, note? }]`。登录用户操作时带 `actorId` 和 `role` |
| `closedAt` | string | 只读* | 办结时间 |
| `manual` | boolean | 只读* | 值班员操作过；服务端模拟器不会再推进它 |

\* 这些字段由服务端维护。外部系统 `PUT` 整条事件时**不带它们也不会被清掉**，服务端会沿用库里的值。

**告警统计**由服务端根据事件计算，**不能通过 `PATCH /metrics` 直接写**（写了会被忽略），否则顶栏数字会和事件列表对不上：

| 指标 | 口径 |
| --- | --- |
| `alarms` | 未办结的告警数（`status ≠ closed`） |
| `overdue` | 未办结且已过 `deadline` 的告警数 |
| `disposalRate` | 近 24 小时上报的告警中已办结的比例，% |

超时数会随时间变化，服务端每 `STATS_INTERVAL_MS`（默认 30 秒）重算一次，有变化才推送。

### 指标 `metrics`

一个扁平对象，值都是数字：

| 键 | 含义 | 单位 |
| --- | --- | --- |
| `population` | 常住人口 | 万人 |
| `vehicles` | 在途车辆 | 辆 |
| `congestion` | 路网拥堵指数 | ≥ 1 |
| `aqi` | 全域 AQI | |
| `alarms` | 实时告警数（**只读**，见上） | 起 |
| `overdue` | 超时告警数（**只读**） | 起 |
| `online` | 设备在线率 | % |
| `energy` | 今日综合能耗 | 万 kWh |
| `visitors` | 景区实时客流 | 万人次 |
| `disposalRate` | 事件处置率（**只读**） | % |

也可以写入新的键，服务端会保存并推送，前端目前只显示上表里的这些。

---

## 5. 接口

### 读（需要登录）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查（免登录）：`{ ok, repo, simulate, ingest, publicRead, amapProxy, clients, time }` |
| GET | `/snapshot` | 完整快照：`{ metrics, energy, env, cameras, od, events }`。events = 最近 `SNAPSHOT_EVENTS` 条（默认 50）+ **全部未办结告警** |
| GET | `/workflow` | 处置流程定义：状态、动作、部门、时限。外部系统和新前端可以据此生成界面 |
| GET | `/metrics` | 指标 |
| GET | `/{collection}` | `{ items: [...] }`。events 支持 `?limit=`（默认 100，最大 2000）、`?level=`、`?status=`（可逗号分隔多个，如 `reported,dispatched`）、`?active=true`（只要未办结告警）、`?since=<ISO 时间>`，结果按时间升序 |
| GET | `/{collection}/{id}` | 单条记录，不存在返回 404 |

### 写（需要令牌）

| 方法 | 路径 | 请求体 | 说明 |
| --- | --- | --- | --- |
| PUT | `/{collection}` | `{ items: [完整记录] }` | 批量新增或**整条替换**，每次最多 1000 条 |
| PATCH | `/{collection}` | `{ items: [{ id, ...要改的字段 }] }` | 批量**部分更新**，只改传入的字段。不存在的 id 不会被创建，会出现在返回的 `missing` 里 |
| DELETE | `/{collection}/{id}` | | 删除。前端会自动移除该点位 |
| PATCH | `/metrics` | `{ 键: 数值, ... }` | 更新指标（`alarms` 会被忽略） |

**选 PUT 还是 PATCH**：设备心跳只报状态时用 PATCH（例如 `{ id, online }`），否则用 PUT 会把名称、道路等字段清空。

### 示例

```bash
API=http://localhost:8080/api/v1
TOKEN=你的INGEST_TOKEN

# 监控点位上下线（部分更新）
curl -X PATCH $API/cameras -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"items":[{"id":"LC-0012","online":false}]}'

# 新增一个空气微站（用经纬度）
curl -X PUT $API/env -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"items":[{"id":"env-08","name":"东昌湖北岸站","aqi":63,"pm25":40,"lnglat":[115.962,36.452]}]}'

# 推送一条告警（进入「待派单」）
curl -X PUT $API/events -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"items":[{"id":"12345-20261220-0081","level":"warn","source":"12345","text":"柳园路占道经营投诉","lnglat":[115.981,36.447]}]}'

# 后台系统直接流转（持令牌；actor 是写进时间线的操作人名称）
curl -X POST $API/events/12345-20261220-0081/actions -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"action":"dispatch","dept":"urban-mgmt","actor":"12345 热线"}'

# 以登录用户身份读数据（脚本里先登录拿 Cookie）
curl -c cj -X POST $API/auth/login -H 'Content-Type: application/json' -d '{"username":"leader","password":"..."}'
curl -b cj $API/snapshot

# 或者：工单在 12345 系统里流转，只把结果同步过来（时间线上会记一条「外部同步」）
curl -X PATCH $API/events -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"items":[{"id":"12345-20261220-0081","status":"closed"}]}'

# 更新指标
curl -X PATCH $API/metrics -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"vehicles":23410,"congestion":1.63}'
```

---

## 6. 事件处置流程

```
 待派单 reported ──派单──▶ 已派单 dispatched ──签收──▶ 处置中 processing ──提交办结──▶ 待核查 reviewing ──核查通过──▶ 已办结 closed
    │                         │                                                          │
    └──无效结案──▶ closed       └──退回──▶ reported                                         └──驳回重办──▶ processing
```

| 动作 `action` | 起始状态 | 结果状态 | 必填参数 |
| --- | --- | --- | --- |
| `dispatch` 派单 | reported | dispatched | `dept` |
| `dismiss` 无效结案 | reported | closed | `note` |
| `accept` 签收 | dispatched | processing | |
| `return` 退回 | dispatched | reported | `note` |
| `submit` 提交办结 | processing | reviewing | `note` |
| `approve` 核查通过 | reviewing | closed | |
| `reject` 驳回重办 | reviewing | processing | `note` |

### `POST /api/v1/events/{id}/actions`

```json
{ "action": "dispatch", "dept": "traffic-police", "note": "可选" }
```

返回流转后的完整事件记录，同时通过 WebSocket 推送给所有大屏。

| 状态码 | 含义 |
| --- | --- |
| 200 | 成功 |
| 400 | 缺少必填参数（`missing_param`）、部门不存在（`bad_dept`）、未知动作 |
| 401 | 未登录 |
| 403 | 角色不允许（`forbidden`，如领导点派单、城管的人签交警的单），或 `ACTIONS_REQUIRE_TOKEN=1` |
| 404 | 事件不存在 |
| 409 | 当前状态不允许该动作（`bad_transition`），或对 `info` 事件操作（`not_alarm`）。`message` 是可以直接展示的中文说明 |

**谁能做什么**（`src/data/roles.js`，前后端共用，服务端裁决）：

| 角色 | 可执行的动作 | 范围 |
| --- | --- | --- |
| `leader` 领导 | 无（只读） | 看大屏、事件和时间线 |
| `operator` 值班员 | `dispatch` `dismiss` `approve` `reject` | 全部工单 |
| `handler` 处置员 | `accept` `return` `submit` | **只限派给本部门的工单**（用户的 `dept` = 事件的 `dept`） |
| `admin` 管理员 | 全部 | 全部工单（兜底） |
| 后台系统（`INGEST_TOKEN`） | 全部 | 全部工单 |

- 登录用户的操作人**一律取自登录身份**，请求体里的 `actor` 被忽略，不能冒名；只有后台系统可以用 `actor` 指定名称。
- 每一次流转——包括被拒绝的尝试——都写进审计日志（第 7 节）。
- `ACTIONS_REQUIRE_TOKEN=1`：只有后台系统能流转，所有登录用户只读。适合「工单以 12345 等外部系统为准、本平台只展示」的部署方式。

**部门和时限**是项目定制数据，在 `src/data/org.js` 里配置（阶段 4 搬进配置后台）。状态机本身在 `src/data/workflow.js`，前端、后端、模拟器共用。

---

## 7. 登录、角色与审计

### 会话

- 登录成功后服务端下发 Cookie `city_session`（JWT，`HttpOnly` + `SameSite=Strict`，HTTPS 下自动 `Secure`），前端拿不到令牌本身，XSS 也偷不走。
- 有效期 `SESSION_HOURS`（默认 12 小时，一个班次）。到期后接口返回 401、WebSocket 以关闭码 **4001** 断开，前端回到登录页并提示「登录已失效」。
- **立即吊销**：用户改口令、被管理员重置口令、改角色 / 部门、停用后，旧凭证马上失效（每个用户有一个凭证版本号，每次请求都核对），他已经打开的大屏会被 4001 踢下线。
- **登录限流**：同一 IP + 用户名 15 分钟内失败 5 次，或同一用户名累计失败 10 次，锁定 15 分钟（`429`）。失败提示统一为「用户名或口令错误」，不泄露账号是否存在。
- **口令**：scrypt 加盐哈希存储；至少 8 位、同时包含字母和数字、不能与用户名相同。管理员新建或重置的账号首次登录**必须改口令**，改之前只能访问 `/auth/me`、`/auth/password`、`/auth/logout`（其他接口返回 `403 must_change_password`）。

### 首次部署

库里没有任何用户时，服务端自动创建管理员 `admin`：

- 设置了 `ADMIN_PASSWORD`：用它作口令；
- 没设置：随机生成口令，**只在启动日志里打印一次**，首次登录须修改。

`DEMO_USERS=1` 时另外创建演示账号（口令统一为 `Demo1234`，管理员 `admin` 在没设 `ADMIN_PASSWORD` 时也是这个口令）。**正式环境不要开。**

| 用户名 | 姓名 | 角色 | 部门 |
| --- | --- | --- | --- |
| `admin` | 系统管理员 | 管理员 | |
| `leader` | 张局长 | 领导 | |
| `operator` | 李值班 | 值班员 | |
| `handler` | 王警官 | 处置员 | 交警大队 |
| `handler2` | 赵队员 | 处置员 | 城管执法局 |

### 接口

| 方法 | 路径 | 谁 | 说明 |
| --- | --- | --- | --- |
| GET | `/auth/config` | 任何人 | `{ demo, demoUsers, publicRead, roles }`，登录页用 |
| POST | `/auth/login` | 任何人 | `{ username, password }` → `{ user }` 并下发 Cookie。用户名不区分大小写 |
| POST | `/auth/logout` | 任何人 | 清除 Cookie |
| GET | `/auth/me` | 登录用户 | `{ user, sessionExpiresAt }` |
| POST | `/auth/password` | 登录用户 | `{ oldPassword, newPassword }`，成功后换发新 Cookie，其他设备上的登录失效 |
| GET | `/users` | 管理员 | 用户列表（不含口令哈希） |
| POST | `/users` | 管理员 | `{ username, name, role, dept?, password? }`。不给 `password` 时系统生成，**只在本次响应的 `initialPassword` 里出现一次** |
| PATCH | `/users/{id}` | 管理员 | `{ name?, role?, dept?, disabled? }`。处置员必须有部门；不能停用自己或改自己的角色；系统至少保留一个可用的管理员（`409`） |
| POST | `/users/{id}/reset-password` | 管理员 | → `{ password }` 一次性临时口令 |
| GET | `/audit` | 管理员 | 审计日志，新的在前。参数：`limit`（≤500）、`beforeId`（翻页）、`actorId`、`action`（前缀匹配，如 `incident`）、`ok`、`since` |

用户对象：`{ id, username, name, role, dept, disabled, mustChangePassword, lastLoginAt, createdAt }`。

### 审计日志

记录「谁、什么时候、从哪个 IP、做了什么、成功与否」：

| `action` | 何时记录 |
| --- | --- |
| `auth.login` / `auth.logout` / `auth.password` | 登录（含失败原因：口令错误、账号不存在、已停用、已锁定）、退出、改口令 |
| `user.create` / `user.update` / `user.reset_password` | 用户管理；`update` 的 `detail.changes` 带修改前后的值 |
| `incident.<动作>` | 每一次工单流转，包括被拒绝的尝试；`detail` 带状态变化和派往部门 |
| `ingest.put` / `ingest.patch` / `ingest.delete` | 后台系统的每次写入（含被拒绝的），`target` 是集合名 |

保留 `AUDIT_RETAIN_DAYS` 天（默认 180 天，满足《网络安全法》网络日志留存不少于六个月的要求），每 6 小时清理一次。
表 `audit_log` 只追加，`detail` 为 jsonb，可以直接用 SQL 出报表。部署在 nginx 后面时要设 `TRUST_PROXY=1`，否则记下的 IP 全是 nginx 的。

### 高德安全密钥代理

高德 JSAPI 2.0 的「安全密钥」如果写在前端（`VITE_AMAP_SECURITY_CODE`），任何访问者打开开发者工具就能拿到，配合 Key 盗刷你的配额。正式环境改用代理：

1. 在服务端设置 `AMAP_SECURITY_CODE=<安全密钥>`，前端**不要**设置 `VITE_AMAP_SECURITY_CODE`（只保留 `VITE_AMAP_KEY`）；
2. 前端自动设置 `window._AMapSecurityConfig = { serviceHost: '<本站>/_AMapService' }`，JSAPI 的数据请求发到本站；
3. 服务端在请求末尾附加 `jscode` 后转发给高德（路径映射与高德官方 nginx 示例一致），并且**要求登录**，防止别人借你的站点刷量。

`deploy/nginx.conf` 和 Vite 开发服务器都已把 `/_AMapService/` 转给后端。`/health` 的 `amapProxy` 字段显示代理是否启用。

---

## 8. 站点配置（配置后台 `/admin`）

地标点位、片区介绍、图层名称与默认开关、顶部指标卡可以在 **`/admin` 页面**上增删改（仅管理员），存入数据库，
已打开的大屏实时生效。

### 默认值 + 覆盖项

`src/data/city.js`（地标、片区、图层）和 `src/data/siteConfig.js` 的 `DEFAULT_CARDS`（指标卡）是**出厂默认值**，随代码升级；
数据库表 `site_config` **只存管理员改过的部分**。大屏启动时把覆盖项叠到默认值上（`mergeKind`）。

- 没改过的条目随代码更新自动生效；改过的条目只保存改动的字段，其余字段仍跟随默认值；
- 任何一条都能「恢复默认」（删掉覆盖项）；
- 配置接口不通、数据坏了：大屏退回 `city.js`，照常可用。

| 类别 `kind` | 可新增 | 可删除 | 可配置字段 |
| --- | --- | --- | --- |
| `landmark` 地标 | ✅ | ✅（内置的为隐藏） | `name` `en` `layer`（tourism/buildings/traffic/network） `district` `pos` `height` `tag` `desc` `metrics[{label,value}]` |
| `district` 片区 | | | `name` `short` `intro` `area` `population` `metrics[{label,value,unit,max}]` |
| `layer` 图层 | | | `name` `desc` `defaultOn` `hidden`（停用：侧栏不显示、场景不画） |
| `card` 指标卡 | ✅ | ✅ | `key` `label` `unit` `digits` `warn` `bad` `dir`（high/low） `order` `hidden` |

**不可配置**：片区范围和颜色、建筑生成参数、路网水系等几何。改了会让建筑重新生成、与真实地理对不上，属于阶段 6「城市配置包」。

- 地标的 `pos` 是场景坐标；后台可以在地图上点选，或输入高德 GCJ-02 经纬度换算。后台指定过坐标的地标不再被高德 POI 坐标吸附。
- 新增指标卡的 `key` 对应 `/metrics` 里的字段：外部系统 `PATCH /metrics` 推一个新字段（如 `{"waterLevel": 33.1}`），后台加一张卡就能上屏，不用改前端。内置卡的 `key` 不能改；告警卡（`alarms`）有专门行为（显示超时数、点击打开处置中心）。

### 接口

| 方法 | 路径 | 谁 | 说明 |
| --- | --- | --- | --- |
| GET | `/config` | 登录用户 | `{ items: [覆盖项], kinds }`。快照里也带一份（`snapshot.config`） |
| GET | `/config/defaults` | 管理员 | 出厂默认值 `{ landmark: [], district: [], layer: [], card: [] }` |
| PUT | `/config/{kind}/{id}` | 管理员 | `{ data: {...改动字段} }` 新增或修改（新增项须字段齐全）；`{ deleted: true }` 隐藏内置项 / 删除新增项 |
| DELETE | `/config/{kind}/{id}` | 管理员 | 删除覆盖项：内置项恢复默认，新增项被删除 |

覆盖项：`{ kind, id, data, deleted, updatedAt, updatedBy }`。校验规则在 `src/data/siteConfig.js`（前后端共用），错误返回 `400` 和中文 `message`。
每次修改都记审计（`config.update` / `config.reset` / `config.delete`，含修改前后的值），并推送 `{ "type": "config", "data": { "items": [...] } }`。

```bash
# 脚本批量导入地标（先以管理员登录拿 Cookie）
curl -b cj -X PUT $API/config/landmark/pier-east -H 'Content-Type: application/json' \
  -d '{"data":{"name":"东关码头","layer":"tourism","pos":[22.4,3.1],"metrics":[{"label":"泊位","value":"12 个"}]}}'
```

mock 模式（不接后端）下，后台把配置存在浏览器 `localStorage` 里，同一浏览器打开的大屏同样实时生效，便于单机演示。

---

## 9. AI 城市助手

大屏底栏「✦ AI 助手」打开对话面板。用自然语言操作大屏、查询告警、生成运行简报，例如
「去古城，只看文旅和事件处置」「南部制造区有没有超时告警，带我去看看」「生成一份全域运行简报」。

### 工作方式

```
浏览器 ──POST /assistant/chat──▶ 服务端 ──Claude API（tool use）──▶ Claude
   ▲                              │  ◀── tool_use: query_alarms ──┘
   │                              │  对着仓库实时数据执行，结果交回模型
   │                              │  ◀── tool_use: fly_to / set_layers
   │                              │  校验目标，生成「动作」
   └──── { reply, actions } ◀─────┘  ◀── 最终回复
浏览器执行动作：镜头飞行、图层开关（复用大屏已有的方法）
```

- **API Key 只在服务端**（`ANTHROPIC_API_KEY`），浏览器只和本平台后端通信。
- 一句话一个 HTTP 请求，工具循环在服务端跑完（每句最多 6 轮工具调用）。
- 对话历史存在服务端内存里，只追加不改写；一段对话最多 20 句，30 分钟无操作自动清除，服务重启后清空（前端会自动开新对话）。
- 每次提问记审计（`assistant.chat`，含问题前 80 字、调用了哪些工具、token 用量），按用户限流（默认每分钟 12 次）。
- 需要登录，任何角色都能用（助手只能看和操作大屏，不能派单、办结、改配置）。即使 `PUBLIC_READ=1` 也要登录 —— 调用有费用，要记到人。

| 工具 | 在哪执行 | 作用 |
| --- | --- | --- |
| `fly_to` | 服务端校验，前端执行 | 镜头飞到地标 / 片区 / 告警点位，或回到全域。地标所在图层关着时自动打开 |
| `set_layers` | 服务端校验，前端执行 | 打开、关闭、「只看」图层。底座图层不能关，管理员停用的图层不能开 |
| `query_alarms` | 服务端 | 按范围（未办结 / 超时 / 全部）、等级、片区、来源查询告警 |
| `generate_brief` | 服务端 | 取简报所需数据（核心指标、告警统计、需关注告警、片区概况），由模型写成简报 |

工具定义和执行逻辑在 `src/data/assistant.js`（前后端共用）。地标、片区、图层目录取自配置后台合并后的结果，
后台改了名称、新增了地标，下一句话就能用上。

**离线模式**：没有配置 `ANTHROPIC_API_KEY` 时（或前端 mock 模式），助手用关键词解析处理几类常用指令
（飞到某处、开关图层、查告警、生成简报），面板上标注「离线模式」。适合演示环境和无外网的内网部署。

### 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/assistant/status` | `{ enabled, mode: "claude" \| "offline" \| "off", model?, suggestions }` |
| POST | `/assistant/chat` | 见下 |
| DELETE | `/assistant/conversations/{id}` | 清空一段对话（「新对话」按钮） |

```jsonc
// POST /api/v1/assistant/chat
{
  "message": "去古城，只看文旅和事件处置",          // 1–500 字
  "conversationId": "…",                            // 可选，沿用上一句返回的 id
  "view": { "level": "city", "district": null, "selected": null, "layers": ["terrain", "traffic"] }  // 可选，当前画面
}
// → 200
{
  "conversationId": "…",
  "mode": "claude",
  "reply": "已进入中华水上古城，只显示文旅景区和事件处置。",
  "actions": [
    { "type": "fly_to", "target_type": "district", "id": "ancient", "name": "中华水上古城" },
    { "type": "set_layers", "show": ["tourism", "incidents"], "hide": ["gis", "roads", "…"] }
  ],
  "tools": [{ "name": "fly_to", "ok": true }, { "name": "set_layers", "ok": true }],
  "turnsLeft": 19
}
```

`actions[].type`：`fly_to`（`target_type` = landmark / district / alarm / city）、`set_layers`、`brief`（回复是一份简报）。

| 状态码 | `error` | 含义 |
| --- | --- | --- |
| 409 | `busy` / `conversation_full` | 上一句未完成 / 对话太长（前端自动开新对话重发） |
| 429 | `rate_limited` | 超过每人每分钟次数 |
| 502 | `upstream_auth` | 服务端 Key 无效 |
| 502 | `upstream_rejected` / `upstream_error` | Claude API 拒绝或出错（该段对话被丢弃） |
| 503 | `assistant_disabled` / `upstream_busy` | 未启用 / Claude API 限流 |
| 504 | `upstream_unreachable` | 服务器连不上 Claude API（检查外网或代理） |

上游错误不透传原文（里面可能有账号信息），详细原因看服务端日志。

### 模型与费用

默认模型 `claude-opus-5-5`，思考深度 `ASSISTANT_EFFORT=low`（大屏以短指令为主，响应快、费用低；需要更细致的简报可调到 `medium`）。
请求开启了服务端兜底（`fallbacks: "default"`）：安全分类器误拒时，由 API 在同一次调用内换模型重试。
费用主要取决于对话长度：每句都会带上这段对话的全部历史，所以一段对话限制在 20 句。

---

## 10. 实时推送 `WS /api/v1/stream`

连上后服务端依次发送：

握手时校验登录 Cookie（未登录直接拒绝）。登录到期或被吊销时服务端以关闭码 `4001` 断开，客户端应回到登录页而不是重连。

1. `{ "type": "hello", "version": 1, "repo": "postgres" }`
2. `{ "type": "snapshot", "data": { ...与 GET /snapshot 相同 } }`
3. 之后的每次变化：

```jsonc
{ "type": "metrics", "data": { "aqi": 61 } }                        // 指标补丁
{ "type": "upsert", "collection": "cameras", "items": [ {...} ] }    // 完整记录
{ "type": "remove", "collection": "env", "ids": ["env-08"] }
{ "type": "config", "data": { "items": [ {...} ] } }                 // 站点配置变更（整份），见第 8 节
```

- 每次（重）连都会先收到完整快照，所以**断线期间丢失的消息不需要补**。前端断线后按 1s、2s、4s…（最长 15s）的间隔自动重连。
- 服务端每 30s 发送一次 ping，收不到 pong 的连接会被断开。经过反向代理时，代理的读超时要大于 30s（`deploy/nginx.conf` 设的是 1h）。
- 消息格式与前端的 `src/data/protocol.js` 完全一致，前后端共用这份代码。

---

## 11. 数据库

表结构见 `server/db/schema.sql`，服务启动时自动建表（可重复执行）。数据库为空时自动写入种子数据。

| 表 / 视图 | 内容 |
| --- | --- |
| `features` | energy / env / cameras / od，业务字段放在 `attrs`（jsonb），几何放在 `geom` |
| `events` | 事件。`dept` / `deadline` / `closed_at` 单独成列，便于按部门、超时统计；时间线在 `attrs->'history'` |
| `metrics_current` | 指标当前值 |
| `metrics_history` | 指标历史，每分钟一条，供后续做趋势图和报表 |
| `users` | 用户：角色、部门、scrypt 口令哈希、凭证版本号 |
| `audit_log` | 审计日志（只追加） |
| `site_config` | 配置后台的覆盖项（只存改过的部分，见第 8 节） |
| `attachments` | 移动端巡查的现场照片（`bytea`），id = 内容 SHA-256 前 32 位；`event_id` 为空的 24 小时后清理，见第 13 节 |
| `v_energy` `v_env` `v_cameras` `v_od` `v_events` | 字段展开后的视图，QGIS、帆软、Superset 等工具可以直接连。`v_events` 带 `overdue`（是否超时）和 `steps`（流转步数） |

从阶段 1 升级时不需要手动迁移：服务启动时会把旧的 `open` 状态改成 `reported`，并补上新列。

`npm run db:reset`（在 `server/` 下执行）会清空并重建所有表。

---

## 12. 服务端配置

见 `server/.env.example`。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 空 | 不填就用内存仓库（重启后丢数据），适合演示 |
| `INGEST_TOKEN` | 空 | 写接口令牌，不填时写接口关闭 |
| `SIMULATE` | `0` | `1` = 服务端生成模拟数据，并且会落库、推送 |
| `SIMULATE_MS` | `1600` | 模拟器多久跑一次，毫秒 |
| `CORS_ORIGIN` | 空 | 前端与后端不同源时填写前端地址 |
| `SNAPSHOT_EVENTS` | `50` | 快照里带多少条最近事件（未办结告警另外全部带上） |
| `ACTIONS_REQUIRE_TOKEN` | `0` | `1` = 工单只允许后台系统流转，登录用户只读，见第 6 节 |
| `JWT_SECRET` | 随机 | 登录凭证签名密钥。不设时每次启动随机生成（重启后所有人重新登录）。**正式环境必须设置**，docker compose 里是必填 |
| `SESSION_HOURS` | `12` | 登录有效期（小时） |
| `ADMIN_PASSWORD` | 空 | 首次启动创建 `admin` 的口令；不设则随机生成并打印一次 |
| `DEMO_USERS` | `0` | `1` = 创建演示账号，见第 7 节 |
| `PUBLIC_READ` | `0` | `1` = 读接口和实时推送免登录（内网展示终端），工单操作仍要登录 |
| `TRUST_PROXY` | `0` | 在 nginx 等反向代理之后设为 `1`，审计才能记到真实 IP、Cookie 才能按 HTTPS 加 `Secure`（compose 里已设） |
| `COOKIE_SECURE` | `auto` | `auto` = HTTPS 访问时加 `Secure`；`1` 总是加；`0` 从不 |
| `AUDIT_RETAIN_DAYS` | `180` | 审计日志保留天数 |
| `AMAP_SECURITY_CODE` | 空 | 高德安全密钥，填写后启用 `/_AMapService` 代理，见第 7 节 |
| `ANTHROPIC_API_KEY` | 空 | Claude API Key，AI 助手用；不填时助手为离线模式，见第 9 节 |
| `ASSISTANT` | `1` | `0` = 关闭 AI 助手 |
| `ASSISTANT_MODEL` | `claude-opus-5-5` | 助手使用的模型 |
| `ASSISTANT_EFFORT` | `low` | 思考深度 `low` / `medium` / `high` |
| `ASSISTANT_RATE_PER_MIN` | `12` | 每人每分钟最多提问次数 |
| `ASSISTANT_FALLBACK` | `1` | Claude API 连不上 / 繁忙 / 故障时自动降级为离线模式（回复带 `degraded` 字段）；`0` = 直接报错。Key 无效、请求被拒不降级 |
| `STATS_INTERVAL_MS` | `30000` | 多久重算一次告警统计，`0` = 不定时重算 |
| `HOST` / `PORT` | `127.0.0.1` / `3100` | 容器里 `HOST` 要设为 `0.0.0.0`（镜像里已设好） |

> 接入真实数据后把 `SIMULATE` 设为 `0`，否则模拟器会继续改动数据库里的数据。

---

## 13. 移动端巡查（`/m`）

手机 H5 页面，与大屏共用账号和工单流程（第 6 节）：巡查员现场发现问题 → 上报（照片 + 定位 + 描述）→ 「待派单」→ 值班员派单 → 处置员签收 → 拍照回传（提交办结）→ 值班员核查。
离线 / 内网部署、HTTPS 定位要求见 [DEPLOY-OFFLINE.md](DEPLOY-OFFLINE.md)。

照片和业务请求分开发：先逐张 `POST /attachments` 拿到 id，再在上报或工单动作里带上 id 列表。弱网时一张失败只重传这一张。

### `POST /api/v1/attachments`（登录）

```jsonc
// 请求：data 为 base64，可带 data:image/jpeg;base64, 前缀
{ "data": "data:image/jpeg;base64,/9j/4AAQ..." }
// 201
{ "id": "eded7331f110b3186ce59b1d600fed2d", "mime": "image/jpeg", "size": 848522, "url": "/api/v1/attachments/eded…", "eventId": null, "uploadedBy": "u-…", "createdAt": "…" }
```

- 只接受 JPEG / PNG / WebP，**按文件头判断**，不看客户端声明的类型；单张 ≤ 2 MB（手机端已压缩到长边 1600 像素）。
- id 是内容哈希：同一张照片重复上传返回同一个 id，不会多存。
- 上传后 24 小时内没有被上报 / 回传引用的照片自动删除。

### `GET /api/v1/attachments/{id}`（同读接口权限）

返回图片本身，带 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'`，浏览器私有缓存一年（内容按哈希寻址，不会变）。

### `POST /api/v1/events/report`（值班员 / 处置员 / 管理员）

```jsonc
{
  "id": "patrol-mxvvhil4-k3f9a1",          // 手机端生成，patrol- 开头；重复提交幂等
  "level": "warn",                          // warn（24 小时）| bad（2 小时）
  "text": "井盖缺失：人行道东侧，已放置锥桶",
  "lnglat": [115.98516, 36.45357],          // 事件位置（GCJ-02），或 pos（场景坐标）；都不给时用 location
  "location": { "lnglat": [115.98516, 36.45357], "accuracy": 9, "by": "gps" },  // 上报人位置；by: gps | pick（地图选点）
  "attachments": ["eded7331f110b3186ce59b1d600fed2d"]   // 最多 6 张
}
```

- 201 返回事件记录：`source: "patrol"`、`status: "reported"`、`reporter: { id, name, dept }`，时间线第一步带照片和位置。大屏通过 WebSocket 实时收到。
- **幂等**：同一个人重复提交同一个 `id` 返回 200 和已有记录（弱网下回包丢了再发不会重复建单）；别人用同一个 `id` 返回 409。
- 领导账号 403；照片不存在、不是本人上传、已用于其他事件 → 400 `bad_attachment`。
- 记审计 `incident.report`。

### 工单动作带照片和位置

第 6 节的 `POST /api/v1/events/{id}/actions` 增加两个可选字段，原样记到这一步的时间线上：

```jsonc
{
  "action": "submit",
  "note": "已加装临时盖板并设置围挡",
  "attachments": ["…", "…"],
  "location": { "lnglat": [115.9851, 36.4561], "accuracy": 6, "by": "gps" }
}
```

照片校验规则同上报；校验不通过时整个动作不执行（工单状态不变）。审计 `detail.photos` 记照片张数。
事件的全部照片 = 时间线各步 `attachments` 的并集（`src/data/patrol.js` 的 `eventAttachments`）。

### 弱网重发（手机端行为，供对接参考）

- 每次上报 / 回传先进「待发送」队列（localStorage），按顺序发：照片 → 业务请求；已传成功的照片记下 id，重试时跳过。
- 无响应、超时、5xx、429：退避重试（5 秒起，最长 60 秒），联网事件立即重试；401：保留，重新登录后继续；其他 4xx：标为失败，由用户决定重试或放弃。
- 动作重发收到 409 且事件最后一步正是本人的这个动作：说明上次其实已成功，视为成功。
