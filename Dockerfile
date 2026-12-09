# LuxGame: one container, one port (3000).
# server.ts (Node) serves the built frontend, proxies /api and the /ws WebSocket to the
# FastAPI simulation on 127.0.0.1:8765, and starts and stops that Python process itself.

FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run lint && npm run build

FROM node:22-bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv tini curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
# server.ts uses /app/.venv when it exists, so Python dependencies live there.
COPY requirements.txt ./
RUN python3 -m venv /app/.venv \
    && /app/.venv/bin/pip install --no-cache-dir -r requirements.txt
COPY --from=web /app/node_modules ./node_modules
COPY --from=web /app/dist ./dist
COPY package.json server.ts tsconfig.json vite.config.ts ./
COPY backend ./backend
RUN useradd --system --uid 10001 --home-dir /app luxgame && chown luxgame /app
USER luxgame
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1
# tini forwards SIGTERM to Node, which stops the Python simulation and exits cleanly.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--import", "tsx", "server.ts", "--production"]
