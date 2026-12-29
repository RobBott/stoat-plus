FROM node:22-alpine
RUN apk add --no-cache docker-cli
WORKDIR /app
COPY package.json stoat-push-relay.cjs ./
CMD ["node", "stoat-push-relay.cjs"]
