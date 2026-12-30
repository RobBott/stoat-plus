FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY stoat-push-relay.cjs ./
RUN mkdir -p /data && chown -R node:node /data /app
USER node
CMD ["node", "stoat-push-relay.cjs"]
