# Образ с node_modules клиента. Контекст сборки — корень этого репозитория.
# В монорепо тот же образ: docker/Dockerfile.build-client (контекст — корень монорепо).

FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173"]
ARG DEPS_HASH=
LABEL deps.hash="${DEPS_HASH}"
