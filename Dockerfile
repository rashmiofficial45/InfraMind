FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.server.json vite.config.js ./
COPY client ./client
COPY server ./server
COPY shared ./shared
COPY gateway ./gateway
COPY worker ./worker
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS base-runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3001
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/dist-server ./dist-server
USER node
EXPOSE 3001
CMD ["node", "dist-server/server/index.js"]

FROM base-runtime AS runtime-ocr
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*
ENV PDF_OCR_ENABLED=1
USER node

FROM base-runtime AS runtime
