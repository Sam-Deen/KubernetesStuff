FROM node:26-slim

WORKDIR /app

COPY package.json ./
RUN npm install --only=production

COPY *.js ./
COPY public ./public

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "server.js"]
