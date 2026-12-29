FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# L-1 Security: Run as non-root user to reduce blast radius if container is compromised.
# node:alpine ships with a built-in 'node' user (uid 1000). Chown the workdir so the
# unprivileged user can still read dist/ and node_modules/.
RUN chown -R node:node /app
USER node

EXPOSE 9090
# 127.0.0.1, bukan localhost (bisa resolve ke IPv6 ::1 -> unhealthy palsu).
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:9090/health || exit 1
CMD ["node", "dist/index.js"]
ARG GIT_SHA=unknown
ARG BUILD_TIME=unknown
LABEL org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.created=$BUILD_TIME
ENV KR_BUILD_SHA=$GIT_SHA KR_BUILD_TIME=$BUILD_TIME
