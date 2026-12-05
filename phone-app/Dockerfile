FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY shared/package.json shared/tsconfig.json ./shared/
COPY phone-app/package.json phone-app/tsconfig.json phone-app/vite.config.ts ./phone-app/
RUN npm install --workspace=@friday/shared --workspace=@friday/phone-app

COPY shared/src ./shared/src
COPY phone-app/index.html ./phone-app/
COPY phone-app/public ./phone-app/public
COPY phone-app/src ./phone-app/src
RUN npm --workspace=@friday/shared run build && npm --workspace=@friday/phone-app run build

FROM nginx:1.27-alpine
COPY --from=builder /app/phone-app/dist /usr/share/nginx/html
EXPOSE 80
