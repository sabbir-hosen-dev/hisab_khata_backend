FROM node:20-alpine
<<<<<<< HEAD
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY src ./src
ENV NODE_ENV=production
EXPOSE 8080
=======

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src
RUN mkdir -p uploads

ENV NODE_ENV=production
EXPOSE 5000

>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
CMD ["node", "src/server.js"]
