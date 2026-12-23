FROM node:24-alpine
WORKDIR /app/apps/web-gateway
COPY apps/web-gateway/package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY apps/web-gateway/src ./src
COPY apps/web-gateway/public ./public
COPY shared/discovery.mjs /app/shared/discovery.mjs
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
