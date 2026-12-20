# 数据接入 API（v1）

本文档是三维平台与外部系统之间的接口约定。对接方（物联网平台、视频平台、12345 热线、环保监测系统等）
按本文档**把数据推送给后端**，前端大屏会实时更新，不需要改前端代码。

- 基础路径：`/api/v1`
- 数据格式：JSON，UTF-8
- 时间：ISO 8601，UTC（如 `2026-12-20T08:00:00.000Z`）
- 实现：`server/`（Fastify + PostgreSQL/PostGIS），契约测试见 `server/test/api.test.js`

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

- **读接口**：本阶段不鉴权（阶段 3 再加登录和角色）。
- **写接口**（`PUT` / `PATCH` / `DELETE`）：请求头必须带
  ```
  Authorization: Bearer <INGEST_TOKEN>
  ```
  令牌在服务端环境变量 `INGEST_TOKEN` 里配置。**没有配置时写接口全部返回 503**，防止未设令牌就上线。

| 状态码 | 含义 |
| --- | --- |
| 400 | 请求体校验失败，`message` 说明哪个字段不对 |
| 401 | 令牌缺失或错误 |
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

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✅ | 建议用来源系统的工单号，重复推送同一 id 等于更新 |
| `level` | `info` \| `warn` \| `bad` | ✅ | |
| `text` | string | ✅ | ≤ 500 字 |
| `time` | string | | 不填为服务端收到的时间 |
| `status` | `open` \| `closed` | | 不填时：`info` 为 `closed`，`warn` / `bad` 为 `open` |
| `source` | string | | 来源系统，不填为 `external` |
| `lnglat` / `pos` | [number, number] | | 有位置的事件，阶段 2 会在三维场景里标点 |

**实时告警数** = `level` 为 `warn` 或 `bad`、且 `status = open` 的事件数。它由服务端根据事件计算，
**不能通过 `PATCH /metrics` 直接写**（写了会被忽略），否则顶栏数字会和事件列表对不上。
处置完成后，推送同一 `id`、`status: "closed"` 的事件即可让告警数回落。

### 指标 `metrics`

一个扁平对象，值都是数字：

| 键 | 含义 | 单位 |
| --- | --- | --- |
| `population` | 常住人口 | 万人 |
| `vehicles` | 在途车辆 | 辆 |
| `congestion` | 路网拥堵指数 | ≥ 1 |
| `aqi` | 全域 AQI | |
| `alarms` | 实时告警数（**只读**，见上） | 起 |
| `online` | 设备在线率 | % |
| `energy` | 今日综合能耗 | 万 kWh |
| `visitors` | 景区实时客流 | 万人次 |
| `disposalRate` | 事件处置率 | % |

也可以写入新的键，服务端会保存并推送，前端目前只显示上表里的这些。

---

## 5. 接口

### 读

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查：`{ ok, repo, simulate, ingest, clients, time }` |
| GET | `/snapshot` | 完整快照：`{ metrics, energy, env, cameras, od, events }`，events 只含最近 `SNAPSHOT_EVENTS` 条（默认 50） |
| GET | `/metrics` | 指标 |
| GET | `/{collection}` | `{ items: [...] }`。events 支持 `?limit=`（默认 100，最大 2000）、`?level=`、`?status=`、`?since=<ISO 时间>`，结果按时间升序 |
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

# 推送一条告警，处置后关闭
curl -X PUT $API/events -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"items":[{"id":"12345-20261220-0081","level":"warn","source":"12345","text":"柳园路占道经营投诉","lnglat":[115.981,36.447]}]}'
curl -X PATCH $API/events -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"items":[{"id":"12345-20261220-0081","status":"closed"}]}'

# 更新指标
curl -X PATCH $API/metrics -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"vehicles":23410,"congestion":1.63}'
```

---

## 6. 实时推送 `WS /api/v1/stream`

连上后服务端依次发送：

1. `{ "type": "hello", "version": 1, "repo": "postgres" }`
2. `{ "type": "snapshot", "data": { ...与 GET /snapshot 相同 } }`
3. 之后的每次变化：

```jsonc
{ "type": "metrics", "data": { "aqi": 61 } }                        // 指标补丁
{ "type": "upsert", "collection": "cameras", "items": [ {...} ] }    // 完整记录
{ "type": "remove", "collection": "env", "ids": ["env-08"] }
```

- 每次（重）连都会先收到完整快照，所以**断线期间丢失的消息不需要补**。前端断线后按 1s、2s、4s…（最长 15s）的间隔自动重连。
- 服务端每 30s 发送一次 ping，收不到 pong 的连接会被断开。经过反向代理时，代理的读超时要大于 30s（`deploy/nginx.conf` 设的是 1h）。
- 消息格式与前端的 `src/data/protocol.js` 完全一致，前后端共用这份代码。

---

## 7. 数据库

表结构见 `server/db/schema.sql`，服务启动时自动建表（可重复执行）。数据库为空时自动写入种子数据。

| 表 / 视图 | 内容 |
| --- | --- |
| `features` | energy / env / cameras / od，业务字段放在 `attrs`（jsonb），几何放在 `geom` |
| `events` | 事件，按时间建了索引 |
| `metrics_current` | 指标当前值 |
| `metrics_history` | 指标历史，每分钟一条，供后续做趋势图和报表 |
| `v_energy` `v_env` `v_cameras` `v_od` | 字段展开后的视图，QGIS、帆软、Superset 等工具可以直接连 |

`npm run db:reset`（在 `server/` 下执行）会清空并重建所有表。

---

## 8. 服务端配置

见 `server/.env.example`。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 空 | 不填就用内存仓库（重启后丢数据），适合演示 |
| `INGEST_TOKEN` | 空 | 写接口令牌，不填时写接口关闭 |
| `SIMULATE` | `0` | `1` = 服务端生成模拟数据，并且会落库、推送 |
| `SIMULATE_MS` | `1600` | 模拟器多久跑一次，毫秒 |
| `CORS_ORIGIN` | 空 | 前端与后端不同源时填写前端地址 |
| `SNAPSHOT_EVENTS` | `50` | 快照里带多少条最近事件 |
| `HOST` / `PORT` | `127.0.0.1` / `3100` | 容器里 `HOST` 要设为 `0.0.0.0`（镜像里已设好） |

> 接入真实数据后把 `SIMULATE` 设为 `0`，否则模拟器会继续改动数据库里的数据。
