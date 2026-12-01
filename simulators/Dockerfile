FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY chargers ./chargers
COPY payment ./payment
CMD ["node", "src/server.js"]
