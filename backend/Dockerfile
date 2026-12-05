FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY shared/package.json shared/tsconfig.json ./shared/
COPY backend/package.json backend/tsconfig.json ./backend/
RUN npm install --workspace=@friday/shared --workspace=@friday/backend

COPY shared/src ./shared/src
COPY backend/src ./backend/src
RUN npm --workspace=@friday/shared run build && npm --workspace=@friday/backend run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/shared/package.json ./shared/
COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/backend/package.json ./backend/
COPY --from=builder /app/backend/dist ./backend/dist
COPY --from=builder /app/backend/src/db/schema.sql ./backend/dist/db/schema.sql

EXPOSE 8787
CMD ["node", "backend/dist/server.js"]
