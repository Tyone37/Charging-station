FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
COPY public ./public
RUN mkdir -p /app/uploads/stations && chown -R node:node /app/uploads
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
