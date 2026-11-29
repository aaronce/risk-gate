# Stage 1: install the build tooling and bundle the Node entry into one file (dist/node/cli.mjs).
FROM node:22.23-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build:node

# Stage 2: runtime. The bundle has no runtime dependencies, so there is no node_modules here at all (the smallest "production deps only").
FROM node:22.23-slim
ENV NODE_ENV=production \
    RISK_GATE_DATA_DIR=/data \
    PORT=8080
WORKDIR /app
COPY --from=build /app/dist/node/cli.mjs ./cli.mjs
# /data holds the stored panels; mount a volume here. The image runs as the unprivileged "node" user.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Exec form: node is PID 1 and receives SIGTERM directly (graceful shutdown).
CMD ["node", "cli.mjs", "serve"]
