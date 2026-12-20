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

-- 事件：告警与运行动态。warn / bad 且未办结（status <> closed）的计入「实时告警」
-- 处置流程见 src/data/workflow.js：reported → dispatched → processing → reviewing → closed
-- 时间线（history）放在 attrs 里；dept / deadline / closed_at 单独成列，便于按部门、超时统计
CREATE TABLE IF NOT EXISTS events (
  id          text        PRIMARY KEY,
  time        timestamptz NOT NULL,
  level       text        NOT NULL CHECK (level IN ('info', 'warn', 'bad')),
  status      text        NOT NULL,
  source      text        NOT NULL DEFAULT 'external',
  text        text        NOT NULL,
  attrs       jsonb       NOT NULL DEFAULT '{}',
  geom        geometry(Point, 4326),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- 阶段 2 迁移（可重复执行）：两态 open/closed → 五态处置流程
ALTER TABLE events ADD COLUMN IF NOT EXISTS dept text;
ALTER TABLE events ADD COLUMN IF NOT EXISTS deadline timestamptz;
ALTER TABLE events ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_status_check;
UPDATE events SET status = 'reported', attrs = jsonb_set(attrs, '{status}', '"reported"')
  WHERE status = 'open';
ALTER TABLE events ADD CONSTRAINT events_status_check
  CHECK (status IN ('reported', 'dispatched', 'processing', 'reviewing', 'closed'));
DROP INDEX IF EXISTS events_open_idx;

CREATE INDEX IF NOT EXISTS events_time_idx ON events (time DESC);
CREATE INDEX IF NOT EXISTS events_active_idx ON events (status, level) WHERE status <> 'closed';
CREATE INDEX IF NOT EXISTS events_dept_idx ON events (dept, status);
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
CREATE OR REPLACE VIEW v_events AS
  SELECT id, time, level, status, source, text, dept, deadline, closed_at,
         (status <> 'closed' AND deadline < now()) AS overdue,
         jsonb_array_length(COALESCE(attrs->'history', '[]')) AS steps, geom
  FROM events;
CREATE OR REPLACE VIEW v_od AS
  SELECT id, attrs->>'label' AS label, (attrs->>'volume')::numeric AS volume, geom, updated_at
  FROM features WHERE collection = 'od';

-- 阶段 3：用户与审计
-- 口令用 scrypt 哈希保存（见 server/src/auth/password.js），不保存明文
CREATE TABLE IF NOT EXISTS users (
  id                    text        PRIMARY KEY,
  username              text        NOT NULL,
  name                  text        NOT NULL,
  role                  text        NOT NULL CHECK (role IN ('leader', 'operator', 'handler', 'admin')),
  dept                  text,
  password_hash         text        NOT NULL,
  disabled              boolean     NOT NULL DEFAULT false,
  must_change_password  boolean     NOT NULL DEFAULT false,
  -- 改口令、改角色、停用时 +1，让已签发的登录凭证立即失效
  token_version         integer     NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  last_login_at         timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users (lower(username));

-- 审计日志：登录、用户管理、工单操作、外部数据写入。保留期由 AUDIT_RETAIN_DAYS 控制
CREATE TABLE IF NOT EXISTS audit_log (
  id          bigserial   PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    text,
  actor_name  text,
  role        text,
  action      text        NOT NULL,
  target      text,
  ok          boolean     NOT NULL DEFAULT true,
  ip          text,
  detail      jsonb       NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS audit_at_idx ON audit_log (at DESC);
CREATE INDEX IF NOT EXISTS audit_actor_idx ON audit_log (actor_id, at DESC);
CREATE INDEX IF NOT EXISTS audit_action_idx ON audit_log (action, at DESC);

-- 阶段 4：站点配置（配置后台）
-- 只存管理员改过的部分（覆盖项），默认值在代码里（src/data/city.js、src/data/siteConfig.js）。
-- 删掉一行 = 该条恢复默认。kind: landmark | district | layer | card
CREATE TABLE IF NOT EXISTS site_config (
  kind        text        NOT NULL CHECK (kind IN ('landmark', 'district', 'layer', 'card')),
  id          text        NOT NULL,
  data        jsonb       NOT NULL DEFAULT '{}',
  -- true = 隐藏一条内置的地标 / 指标卡
  deleted     boolean     NOT NULL DEFAULT false,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);

-- 阶段 7：移动端巡查的现场照片
-- id = 内容 SHA-256 的前 32 位（同一张照片重复上传只存一份）。
-- event_id 为空 = 已上传、还没随上报 / 回传提交（弱网时先传照片后提交），超过 24 小时自动清理
CREATE TABLE IF NOT EXISTS attachments (
  id           text        PRIMARY KEY,
  mime         text        NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  size         integer     NOT NULL,
  data         bytea       NOT NULL,
  event_id     text,
  uploaded_by  text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attachments_event_idx ON attachments (event_id);
CREATE INDEX IF NOT EXISTS attachments_orphan_idx ON attachments (created_at) WHERE event_id IS NULL;
