FROM node:26-alpine AS dist
RUN npm run build
FROM nginxinc/nginx-unprivileged:1.30-alpine-slim AS serve
COPY --from=dist /out /usr/share/nginx/html
CMD ["nginx", "-g", "daemon off;"]
