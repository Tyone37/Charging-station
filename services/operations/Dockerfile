FROM node:24-alpine
WORKDIR /app/services/operations
COPY services/operations/package*.json ./
RUN npm ci --omit=dev
COPY services/operations/src ./src
COPY services/operations/migrations ./migrations
COPY shared/discovery.mjs /app/shared/discovery.mjs
USER node
EXPOSE 3002
CMD ["node", "src/server.js"]
