FROM node:26.13.1-alpine AS node

WORKDIR /home/progeo-frontend

# The packages first - before the build args and the .env: this layer only
# depends on package-lock.json, so a changed address or source file does not
# install them again (a minute on a Raspberry Pi). The cache mount keeps npm's
# downloads for when the layer is built again after all (new lock file, or
# Docker removed the intermediate layers from its build cache).
COPY ./frontend/package.json ./frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

ARG FRONTEND_URL
ARG VITE_SERVER_ENV

COPY ./docker/frontend/.env.production ./.env
RUN sed -i -r "s|FRONTEND-TEMPLATE|${FRONTEND_URL}|g" ./.env
RUN sed -i -r "s|SERVER_ENV-TEMPLATE|${VITE_SERVER_ENV}|g" ./.env

COPY ./frontend .
RUN npm audit fix --omit=dev --dry-run --json 2>&1 | tee npm-audit.log
ENV PATH=/home/progeo-frontend/node_modules/.bin:$PATH
#CMD ["tail", "-f", "/dev/null"]

RUN npm run build

# ##########################

FROM nginx:1.31.10-alpine

RUN rm /etc/nginx/conf.d/default.conf
RUN mkdir /usr/share/git/
RUN apk upgrade

## add permissions for nginx user
RUN chown -R nginx:root /var/cache/nginx && \
    chown -R nginx:root /var/log/nginx && \
    chown -R nginx:root /etc/nginx/conf.d
RUN touch /var/run/nginx.pid && chown -R nginx:root /var/run/nginx.pid

COPY --chown=nginx:root docker/frontend/default.conf /etc/nginx/conf.d/default.conf

WORKDIR /usr/share/nginx/html

USER nginx

COPY --from=node --chown=nginx:root /home/progeo-frontend/npm-audit.log /tmp/npm-audit.log
COPY --from=node --chown=nginx:root /home/progeo-frontend/dist /usr/share/nginx/html
COPY --chown=nginx:root ./docker/frontend/default.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
