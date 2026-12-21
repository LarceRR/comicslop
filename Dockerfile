FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY package.json package-lock.json ./
RUN npm ci && npx patchright install chromium
COPY . .
RUN npm run build && npm run web:build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV HOST=0.0.0.0
WORKDIR /app

COPY package.json package-lock.json ./
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npm ci --omit=dev && npx patchright install-deps chromium && npm cache clean --force
COPY --from=build /ms-playwright /ms-playwright
COPY --from=build /app/dist ./dist
COPY --from=build /app/apps/web/dist ./public

EXPOSE 3000
CMD ["sh", "-c", "node dist/infrastructure/database/migrate.js && node dist/main.js"]
