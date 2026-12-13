# 实时数据接口

前端通过统一的数据源接口接收指标与事件（`src/data/sources/`），
用 `.env` 里的 `VITE_DATA_SOURCE` 选择实现：

| 值 | 说明 | 额外配置 |
| --- | --- | --- |
| `mock`（默认） | 前端随机游走 + 事件模板轮播，演示用 | — |
| `http` | 轮询 REST 接口 | `VITE_DATA_URL` 接口根地址 |
| `ws` | WebSocket 推送 | `VITE_DATA_WS` 连接地址 |

配置不完整（如选了 `http` 却没给 `VITE_DATA_URL`）时退回 `mock`，控制台会说明原因。
顶栏右侧的徽标始终如实显示当前状态：**模拟数据 / 连接中 / 实时 / 数据断开**。

## 数据格式

### 指标 Metrics

可以只发部分字段，前端按字段合并。未知字段丢弃；非数值丢弃；越界值夹到范围内。

| 字段 | 含义 | 单位 | 合法范围 |
| --- | --- | --- | --- |
| `population` | 常住人口 | 万人 | 0 – 1000 |
| `vehicles` | 在途车辆 | 辆（整数） | 0 – 10⁷ |
| `congestion` | 路网拥堵指数 | — | 1 – 10 |
| `aqi` | 空气质量指数 | AQI（整数） | 0 – 999 |
| `alarms` | 实时告警 | 起（整数） | 0 – 10⁵ |
| `online` | 设备在线率 | % | 0 – 100 |
| `energy` | 今日综合能耗 | 万 kWh | 0 – 10⁴ |
| `visitors` | 景区实时客流 | 万人次 | 0 – 10⁴ |

数值也可以是数字字符串（`"56"`）。权威定义见 `src/data/sources/schema.js`。

### 事件 Event

```json
{ "id": "10086", "time": "2026-12-13T08:00:05Z", "lv": "warn", "text": "南部产业区 PM2.5 小时均值升至 62μg/m³" }
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `text` | ✅ | 事件内容，超过 120 字截断；为空则整条丢弃 |
| `lv` | | `""` 正常 · `"warn"` 预警 · `"bad"` 告警；其他值按正常处理 |
| `id` | 建议 | HTTP 模式下用于增量拉取（`since`），缺省时前端自动生成 |
| `time` | | ISO 8601 或时间戳；缺省或无法解析时取接收时刻 |

前端只保留最新 6 条。

## HTTP 轮询

```
GET {VITE_DATA_URL}/metrics             → Metrics
GET {VITE_DATA_URL}/events?since={id}   → Event[]（按时间升序，新的在后）
```

- 首次请求不带 `since`，返回最近若干条即可。
- 默认每 3 秒一轮；请求失败时状态转「数据断开」，指标保留最后的值，
  重试间隔指数退避（3s → 6s → 12s … 最长 30s），恢复后回到 3 秒。
- 跨域部署需要返回 `Access-Control-Allow-Origin`，或由同域反向代理转发。

本地联调可以直接用参考实现：

```bash
npm run api:mock          # http://127.0.0.1:8787/api/city/{metrics,events}
```

```ini
VITE_DATA_SOURCE=http
VITE_DATA_URL=http://127.0.0.1:8787/api/city
```

## WebSocket 推送

服务端发 JSON 文本帧：

```json
{ "type": "metrics", "data": { "aqi": 61, "vehicles": 22013 } }
{ "type": "event",   "data": { "id": "10087", "lv": "bad", "text": "二环东路发生轻微追尾" } }
```

- 非 JSON 帧和未知 `type` 忽略。
- 断线自动重连，退避 1s → 2s → 4s … 最长 30s，连上后清零。
- 建议连上后先推一次完整 Metrics。

## 安全

数据接口地址会打包进前端，**不要在 URL 里带密钥**。需要鉴权时用同域 Cookie
或由反向代理注入凭据。
