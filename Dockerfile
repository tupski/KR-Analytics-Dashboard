FROM node:20-alpine AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Dependencies
FROM base AS deps
COPY package.json package-lock.json ./
# Force fresh install (avoid stale cache issues)
RUN npm ci --ignore-scripts
# Reduce image size — purge npm cache after install
RUN npm cache clean --force

# Build
FROM base AS builder
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
# Root tsconfig includes worker sources. Keep their dependencies build-only.
COPY sync-worker/package.json sync-worker/package-lock.json ./sync-worker/
RUN npm ci --prefix sync-worker --ignore-scripts
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Disable stale cache — force fresh compilation every build
RUN rm -rf .next && npm run build

# Production runner
FROM base AS runner
RUN apk add --no-cache postgresql-client
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# Copy migration scripts & SQL (db/migrate.cjs, db/start.cjs, db/migrations/)
COPY --from=builder /app/db/migrate.cjs ./db/migrate.cjs
COPY --from=builder /app/db/start.cjs ./db/start.cjs
COPY --from=builder /app/db/migrations ./db/migrations
USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV NODE_ENV=production
CMD ["node", "db/start.cjs"]
ARG GIT_SHA=unknown
ARG BUILD_TIME=unknown
LABEL org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.created=$BUILD_TIME
ENV KR_BUILD_SHA=$GIT_SHA KR_BUILD_TIME=$BUILD_TIME
