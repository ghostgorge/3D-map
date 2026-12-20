#!/usr/bin/env bash
# 离线 / 内网部署包（阶段 7，详见 docs/DEPLOY-OFFLINE.md）
#
# 在能上网的构建机上执行：
#   scripts/offline-bundle.sh                       # 当前机器的架构
#   PLATFORM=linux/arm64 scripts/offline-bundle.sh  # 鲲鹏 / 飞腾（需要 docker buildx + qemu，或直接在 arm64 机器上跑）
#   SKIP_BUILD=1 scripts/offline-bundle.sh          # 镜像已由 CI 构建并按 .env 里的名字打好标签
#
# 产出 offline-bundle/city-platform-<版本>-<架构>/：
#   images.tar.gz        三个镜像（web / server / db）
#   docker-compose.yml   与仓库一致
#   .env.example         部署时复制为 .env 填写
#   load.sh              目标机执行：导入镜像并启动
#
# 注意：前端的 VITE_* 构建参数（城市包、瓦片地址、高德 Key 等）在构建时写死进 web 镜像，
#       打包前先在 .env 里填好目标环境的值。
set -euo pipefail
cd "$(dirname "$0")/.."

PLATFORM="${PLATFORM:-}"
ARCH="${PLATFORM#linux/}"
ARCH="${ARCH:-$(uname -m)}"
VERSION="${VERSION:-$(git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d)}"
OUT="offline-bundle/city-platform-${VERSION}-${ARCH}"

[ -f .env ] || { echo "缺少 .env：先 cp .env.example .env 并填写目标环境的配置" >&2; exit 1; }
set -a; . ./.env; set +a
SERVER_IMAGE="${SERVER_IMAGE:-city-platform/server:latest}"
WEB_IMAGE="${WEB_IMAGE:-city-platform/web:latest}"
DB_IMAGE="${DB_IMAGE:-postgis/postgis:16-3.4-alpine}"

if [ -n "$PLATFORM" ]; then export DOCKER_DEFAULT_PLATFORM="$PLATFORM"; fi

if [ "${SKIP_BUILD:-0}" = 1 ]; then
  echo "==> 跳过构建，使用已有镜像 ${WEB_IMAGE} / ${SERVER_IMAGE}（SKIP_BUILD=1，例如 CI 已构建好）"
else
  echo "==> 构建镜像（${ARCH}）"
  docker compose build
fi
echo "==> 拉取数据库镜像 ${DB_IMAGE}"
docker pull ${PLATFORM:+--platform "$PLATFORM"} "$DB_IMAGE"

mkdir -p "$OUT"
echo "==> 导出镜像"
docker save "$WEB_IMAGE" "$SERVER_IMAGE" "$DB_IMAGE" | gzip > "$OUT/images.tar.gz"
cp docker-compose.yml "$OUT/"
cp .env.example "$OUT/.env.example"
cat > "$OUT/load.sh" <<'LOAD'
#!/usr/bin/env bash
# 目标机（无外网）执行：导入镜像、启动。首次部署先 cp .env.example .env 并填写
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "先 cp .env.example .env 并填写 INGEST_TOKEN、JWT_SECRET、ADMIN_PASSWORD" >&2; exit 1; }
gunzip -c images.tar.gz | docker load
# --no-build：只用导入的镜像，不会尝试联网构建
docker compose up -d --no-build
docker compose ps
LOAD
chmod +x "$OUT/load.sh"
( cd "$OUT" && sha256sum images.tar.gz docker-compose.yml load.sh > SHA256SUMS )
echo "==> 完成：$OUT（$(du -sh "$OUT" | cut -f1)）"
