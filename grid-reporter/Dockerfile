FROM node:24-bookworm-slim AS deps
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY shared/typescript/package.json ./shared/typescript/
COPY grid-reporter/package.json ./grid-reporter/
RUN npm ci --ignore-scripts -w @svitlo-power/shared-typescript -w svitlo-power-grid-reporter

FROM deps AS build
COPY shared/typescript/tsconfig.json shared/typescript/tsconfig.build.json ./shared/typescript/
COPY shared/typescript/src ./shared/typescript/src
COPY grid-reporter/tsconfig.json grid-reporter/tsconfig.build.json ./grid-reporter/
COPY grid-reporter/src ./grid-reporter/src
# prebuild compiles the shared package first.
RUN npm run build -w svitlo-power-grid-reporter

FROM build AS test
COPY .prettierrc.json ./
WORKDIR /workspace/grid-reporter
COPY grid-reporter/eslint.config.js ./
COPY grid-reporter/test ./test
CMD ["sh", "-c", "npm run lint && npm run format:check && npm test"]

FROM node:24-bookworm-slim AS prod-deps
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY shared/typescript/package.json ./shared/typescript/
COPY grid-reporter/package.json ./grid-reporter/
RUN npm ci --omit=dev --ignore-scripts -w svitlo-power-grid-reporter \
    && mkdir -p grid-reporter/node_modules

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
ARG VERSION=0000.00.00
RUN echo "${VERSION}" > /app/VERSION
# Keep the workspace layout so node_modules/@svitlo-power/shared-typescript
# (a symlink to ../../shared/typescript) resolves.
COPY --from=prod-deps --chown=node:node /workspace/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /workspace/grid-reporter/node_modules ./grid-reporter/node_modules
COPY --from=build --chown=node:node /workspace/shared/typescript/package.json ./shared/typescript/package.json
COPY --from=build --chown=node:node /workspace/shared/typescript/dist ./shared/typescript/dist
COPY --from=build --chown=node:node /workspace/grid-reporter/package.json ./grid-reporter/package.json
COPY --from=build --chown=node:node /workspace/grid-reporter/dist ./grid-reporter/dist
WORKDIR /app/grid-reporter
USER node
EXPOSE 9099
CMD ["node", "dist/src/main.js"]
