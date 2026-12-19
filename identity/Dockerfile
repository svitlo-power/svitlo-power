FROM node:24-bookworm-slim AS deps
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY shared/typescript/package.json ./shared/typescript/
COPY identity/package.json ./identity/
RUN npm ci --ignore-scripts -w @svitlo-power/shared-typescript -w svitlo-power-identity \
    && npm rebuild argon2 -w svitlo-power-identity

FROM deps AS build
COPY shared/typescript/tsconfig.json shared/typescript/tsconfig.build.json ./shared/typescript/
COPY shared/typescript/src ./shared/typescript/src
COPY identity/tsconfig.json identity/tsconfig.build.json ./identity/
COPY identity/src ./identity/src
# prebuild compiles the shared package first.
RUN npm run build -w svitlo-power-identity

FROM build AS test
COPY .prettierrc.json ./
WORKDIR /workspace/identity
COPY identity/eslint.config.js ./
COPY identity/test ./test
COPY identity/scripts ./scripts
CMD ["sh", "-c", "npm run lint && npm run format:check && npm test"]

FROM node:24-bookworm-slim AS prod-deps
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY shared/typescript/package.json ./shared/typescript/
COPY identity/package.json ./identity/
RUN npm ci --omit=dev --ignore-scripts -w svitlo-power-identity \
    && npm rebuild argon2 -w svitlo-power-identity \
    && mkdir -p identity/node_modules

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
ARG VERSION=0000.00.00
RUN echo "${VERSION}" > /app/VERSION
# Keep the workspace layout so node_modules/@svitlo-power/shared-typescript
# (a symlink to ../../shared/typescript) resolves.
COPY --from=prod-deps --chown=node:node /workspace/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /workspace/identity/node_modules ./identity/node_modules
COPY --from=build --chown=node:node /workspace/shared/typescript/package.json ./shared/typescript/package.json
COPY --from=build --chown=node:node /workspace/shared/typescript/dist ./shared/typescript/dist
COPY --from=build --chown=node:node /workspace/identity/package.json ./identity/package.json
COPY --from=build --chown=node:node /workspace/identity/dist ./identity/dist
WORKDIR /app/identity
USER node
EXPOSE 8200 9094
CMD ["node", "dist/src/main.js"]
