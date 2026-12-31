FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsup.config.ts ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:26-alpine
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY LICENSE THIRD_PARTY_LICENSES.md ./
RUN mkdir /data && chown node:node /data

ENV NODE_ENV=production \
    BLINDFOLD_HOME=/data \
    BLINDFOLD_HOST=0.0.0.0
USER node
VOLUME /data
EXPOSE 4321
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-4321}/healthz" || exit 1
CMD ["node", "dist/cli.js", "start", "--no-open"]
