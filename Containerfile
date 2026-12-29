FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
COPY src src
RUN npm ci && npm prune --omit=dev --ignore-scripts
FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
LABEL org.opencontainers.image.source="https://github.com/rubik-cube-man/gemini-mcp"
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY package.json .
RUN mkdir output && chmod 0770 output
USER 10001:0
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(+!r.ok))"
ENTRYPOINT ["node","dist/index.js"]
