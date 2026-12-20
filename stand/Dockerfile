FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY config ./config
COPY src ./src
COPY test ./test
RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

EXPOSE 3000

CMD ["npm", "start"]
