FROM nginx:1.31.10-alpine

RUN apk update && apk add iproute2 iputils-ping
RUN apk upgrade

RUN apk add --no-cache bash curl ca-certificates iproute2 iputils-ping openssl && \
    update-ca-certificates

WORKDIR /etc/nginx/

RUN mkdir -p /etc/letsencrypt && \
    [ ! -f /etc/letsencrypt/options-ssl-nginx.conf ] && \
    touch /etc/letsencrypt/options-ssl-nginx.conf
    
COPY ./docker/nginx/conf.d /etc/nginx/conf.d
COPY ./docker/nginx/snippets /etc/nginx/snippets
COPY ./docker/nginx/nginx.conf /etc/nginx/nginx.conf
COPY ./docker/nginx/fix_host_file.sh /docker-entrypoint.d/50-fix_hosts.sh
COPY ./docker/nginx/robots.txt /var/www/html/robots.txt
# "Wartungsarbeiten" page (snippets/maintenance.conf), logo/font/favicon from the frontend.
COPY ./docker/nginx/maintenance /usr/share/nginx/maintenance/__maintenance
COPY ./frontend/public/assets/progeo-logo.png /usr/share/nginx/maintenance/__maintenance/progeo-logo.png
COPY ./frontend/public/favicon.ico /usr/share/nginx/maintenance/__maintenance/favicon.ico
COPY ./frontend/src/assets/fonts/plus-jakarta-sans/LDIoaomQNQcsA88c7O9yZ4KMCoOg4Ko20yw.woff2 /usr/share/nginx/maintenance/__maintenance/plus-jakarta-sans.woff2
# No certificates or keys in the image (it is public): they come from the
# mounted CERT_LOCAL folder or /etc/letsencrypt at runtime.

RUN sed -i -e 's/\r$//' /docker-entrypoint.d/*.sh
RUN chmod +x /docker-entrypoint.d/*.sh
