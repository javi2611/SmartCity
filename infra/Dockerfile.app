# Imagen única para los cuatro sistemas. Sin dependencias externas:
# el simulador, el servidor WebSocket y el HMI son código propio sobre Node.
FROM node:22-alpine
ARG APP
ENV NODE_ENV=production PORT=8080
WORKDIR /srv

COPY package.json ./
COPY packages ./packages
COPY apps/${APP} ./apps/${APP}
ENV APP_DIR=/srv/apps/${APP}

RUN addgroup -S hmi && adduser -S hmi -G hmi && chown -R hmi:hmi /srv
USER hmi

EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1

CMD ["sh", "-c", "node ${APP_DIR}/index.js"]
