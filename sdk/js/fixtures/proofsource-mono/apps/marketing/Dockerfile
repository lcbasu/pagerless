FROM node:26-alpine AS build
RUN npm run build
FROM nginx:1.31-alpine AS serve
COPY --from=build /app/apps/marketing/dist /usr/share/nginx/html
