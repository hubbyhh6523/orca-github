# 构建阶段：打包 Node 入口（esbuild 把全部依赖打进单个文件）
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build:node

# 运行阶段：只需要 Node + 打包后的单文件，不需要 node_modules
FROM node:24-alpine
WORKDIR /app
COPY --from=build /app/dist/node-server.mjs ./
ENV PORT=8080
EXPOSE 8080
CMD ["node", "node-server.mjs"]
