FROM nginx:alpine

# Remove default nginx files
RUN rm -rf /usr/share/nginx/html/*

# Copy application files
COPY index.html      /usr/share/nginx/html/
COPY css/            /usr/share/nginx/html/css/
COPY js/             /usr/share/nginx/html/js/
COPY models/         /usr/share/nginx/html/models/

# Copy nginx configuration
COPY nginx.conf      /etc/nginx/conf.d/default.conf

EXPOSE 80

# nginx will start automatically as the base image's CMD
