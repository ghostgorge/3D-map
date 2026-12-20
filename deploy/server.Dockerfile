# 后端镜像。构建上下文是仓库根目录：服务端直接复用 src/data、src/gis/projection.js 与城市包 cities/
# 选哪个城市由运行时环境变量 CITY 决定（默认 dongchangfu），镜像里带上全部城市包
FROM node:22-alpine
WORKDIR /app

ARG NPM_REGISTRY=https://registry.npmmirror.com
COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --omit=dev --registry=$NPM_REGISTRY --replace-registry-host=always

COPY src/data src/data
COPY src/gis/projection.js src/gis/projection.js
COPY cities cities
COPY server/src server/src
COPY server/db server/db

ENV HOST=0.0.0.0 PORT=3100 NODE_ENV=production
EXPOSE 3100
USER node
WORKDIR /app/server
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3100/api/v1/health >/dev/null || exit 1
CMD ["node", "src/index.js"]
