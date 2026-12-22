# Runs the app on any computer that has Docker. Start it with: docker compose up -d
FROM node:22-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=optional --no-audit --no-fund && npm cache clean --force
COPY server.js ./
COPY src ./src
COPY shared ./shared
COPY public ./public

ENV IN_DOCKER=1 NO_OPEN=1 LISTEN_HOST=0.0.0.0 DATA_DIR=/data DOWNLOAD_DIR=/downloads
RUN mkdir /data /downloads && chown node:node /data /downloads
USER node
CMD ["node", "server.js"]
