# 前端镜像：构建静态文件，由 nginx 提供，并把 /api 反向代理到后端
FROM node:22-alpine AS build
WORKDIR /app
ARG NPM_REGISTRY=https://registry.npmmirror.com
COPY package.json package-lock.json ./
RUN npm ci --registry=$NPM_REGISTRY --replace-registry-host=always

COPY index.html vite.config.js ./
COPY src src
COPY cities cities
# 构建期参数会写进前端代码（任何访问者可见），不要传真正的密钥
ARG VITE_DATA_SOURCE=ws
ARG VITE_AMAP_KEY=
# 城市包 cities/<id>/，必须与后端的 CITY 一致
ARG VITE_CITY=dongchangfu
# 高德安全密钥不在这里：它放在后端的 AMAP_SECURITY_CODE，前端经 /_AMapService 代理
# 内网部署（阶段 7）：内网瓦片底图、私有化高德 JSAPI，都可留空
ARG VITE_TILE_URL=
ARG VITE_TILE_CRS=gcj02
ARG VITE_AMAP_JSAPI_URL=
ENV VITE_DATA_SOURCE=$VITE_DATA_SOURCE VITE_AMAP_KEY=$VITE_AMAP_KEY VITE_CITY=$VITE_CITY \
    VITE_TILE_URL=$VITE_TILE_URL VITE_TILE_CRS=$VITE_TILE_CRS VITE_AMAP_JSAPI_URL=$VITE_AMAP_JSAPI_URL
RUN npx vite build

FROM nginx:1.27-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
