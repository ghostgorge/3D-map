# 前端镜像：构建静态文件，由 nginx 提供，并把 /api 反向代理到后端
FROM node:22-alpine AS build
WORKDIR /app
ARG NPM_REGISTRY=https://registry.npmmirror.com
COPY package.json package-lock.json ./
RUN npm ci --registry=$NPM_REGISTRY --replace-registry-host=always

COPY index.html vite.config.js ./
COPY src src
# 构建期参数会写进前端代码（任何访问者可见），不要传真正的密钥
ARG VITE_DATA_SOURCE=ws
ARG VITE_AMAP_KEY=
ARG VITE_AMAP_SECURITY_CODE=
ENV VITE_DATA_SOURCE=$VITE_DATA_SOURCE VITE_AMAP_KEY=$VITE_AMAP_KEY VITE_AMAP_SECURITY_CODE=$VITE_AMAP_SECURITY_CODE
RUN npx vite build

FROM nginx:1.27-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
