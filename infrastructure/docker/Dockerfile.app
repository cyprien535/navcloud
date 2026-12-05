FROM node:22-bookworm-slim

WORKDIR /app

# Dépendances système requises par Chromium / Playwright
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxrandr2 \
    libxshmfence1 \
    tar \
    && rm -rf /var/lib/apt/lists/*

COPY package.json ./
RUN npm install --omit=dev && npx playwright install chromium

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
ENV BROWSER_DATA_DIR=/browser-data

RUN mkdir -p /browser-data && chmod 700 /browser-data

EXPOSE 3000
CMD ["npm", "run", "start"]
