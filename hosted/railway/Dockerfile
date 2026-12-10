FROM node:24-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node railway/ railway/

ENV NODE_ENV=production
USER node
CMD ["node", "railway/server.mjs"]
