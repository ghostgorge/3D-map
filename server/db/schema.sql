-- 东昌府区三维平台 · 业务数据表
-- 幂等：服务启动时执行，可重复运行。
--
-- 坐标说明：geom 的 SRID 标为 4326，但坐标值是高德 GCJ-02（与前端、高德底图一致），
-- 不是严格的 WGS-84。与 WGS-84 数据（如 OSM、天地图）叠加分析前需先做偏移纠正。

CREATE EXTENSION IF NOT EXISTS postgis;

-- 设施类：能源站 / 空气微站 / 监控点位 / 通勤 OD
CREATE TABLE IF NOT EXISTS features (
  collection  text        NOT NULL CHECK (collection IN ('energy', 'env', 'cameras', 'od')),
  id          text        NOT NULL,
  attrs       jsonb       NOT NULL DEFAULT '{}',
  geom        geometry(Geometry, 4326),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection, id)
);
CREATE INDEX IF NOT EXISTS features_geom_idx ON features USING gist (geom);

-- 事件：告警与运行动态。warn / bad 且 status = open 的计入「实时告警」
CREATE TABLE IF NOT EXISTS events (
  id          text        PRIMARY KEY,
  time        timestamptz NOT NULL,
  level       text        NOT NULL CHECK (level IN ('info', 'warn', 'bad')),
  status      text        NOT NULL CHECK (status IN ('open', 'closed')),
  source      text        NOT NULL DEFAULT 'external',
  text        text        NOT NULL,
  attrs       jsonb       NOT NULL DEFAULT '{}',
  geom        geometry(Point, 4326),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_time_idx ON events (time DESC);
CREATE INDEX IF NOT EXISTS events_open_idx ON events (status, level) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS events_geom_idx ON events USING gist (geom);

-- 指标
CREATE TABLE IF NOT EXISTS metrics_current (
  key         text             PRIMARY KEY,
  value       double precision NOT NULL,
  updated_at  timestamptz      NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS metrics_history (
  ts          timestamptz      NOT NULL,
  key         text             NOT NULL,
  value       double precision NOT NULL,
  PRIMARY KEY (ts, key)
);

-- 便于 GIS / BI 工具直接读取的类型化视图
CREATE OR REPLACE VIEW v_energy AS
  SELECT id, attrs->>'name' AS name, (attrs->>'load')::numeric AS load, attrs->>'cap' AS cap, geom, updated_at
  FROM features WHERE collection = 'energy';
CREATE OR REPLACE VIEW v_env AS
  SELECT id, attrs->>'name' AS name, (attrs->>'aqi')::numeric AS aqi, (attrs->>'pm25')::numeric AS pm25, geom, updated_at
  FROM features WHERE collection = 'env';
CREATE OR REPLACE VIEW v_cameras AS
  SELECT id, attrs->>'name' AS name, (attrs->>'online')::boolean AS online, attrs->>'type' AS type, attrs->>'road' AS road, geom, updated_at
  FROM features WHERE collection = 'cameras';
CREATE OR REPLACE VIEW v_od AS
  SELECT id, attrs->>'label' AS label, (attrs->>'volume')::numeric AS volume, geom, updated_at
  FROM features WHERE collection = 'od';
