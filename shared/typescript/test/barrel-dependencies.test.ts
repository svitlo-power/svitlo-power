import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

/**
 * The package root barrel must stay free of runtime dependencies.
 *
 * `mongoose` and `@nestjs/mongoose` are **optional** peer dependencies of this
 * package, so a consumer that does not install them — `app-back-end` is the
 * concrete case — would crash at import time with `ERR_MODULE_NOT_FOUND` if the
 * barrel reached them. That is exactly what happened when `link-id.ts` and
 * `query-builder.ts` were first added to the barrel with a
 * `import { Types } from "mongoose"`.
 *
 * The schemas entrypoint (`@svitlo-power/shared-typescript/schemas`) *does*
 * import `@nestjs/mongoose`, which is fine: it is a separate entrypoint that
 * only MongoDB-backed services use. This test guards the root barrel only.
 */

const DIST = resolve(import.meta.dirname, "../dist");

/** Follows relative imports from `index.js` and reports external specifiers. */
function externalImports(entry: string): Map<string, string[]> {
  const seen = new Set<string>();
  const queue = [entry];
  const offenders = new Map<string, string[]>();

  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);

    let source: string;
    try {
      source = readFileSync(resolve(DIST, file), "utf8");
    } catch {
      continue;
    }

    for (const match of source.matchAll(/from "([^"]+)"/g)) {
      const specifier = match[1];
      if (specifier.startsWith(".")) {
        queue.push(specifier.replace(/^\.\//, ""));
        continue;
      }
      // `node:` builtins are always available.
      if (specifier.startsWith("node:")) continue;
      offenders.set(file, [...(offenders.get(file) ?? []), specifier]);
    }
  }

  return offenders;
}

test("the root barrel imports no external package at runtime", () => {
  const offenders = externalImports("index.js");
  assert.deepEqual(
    Object.fromEntries(offenders),
    {},
    "the root barrel must not import an external package: consumers such as " +
      "app-back-end install neither mongoose nor @nestjs/mongoose",
  );
});

test("the ObjectId helpers stay reachable without mongoose", async () => {
  // Imported from source, like every other test in this package: a package
  // cannot reference itself by name in CI, where no self-link is created.
  const shared = (await import("../src/index.js")) as Record<string, unknown>;
  assert.equal(typeof shared.resolveLinkId, "function");
  assert.equal(typeof shared.resolveLinkIds, "function");
  assert.equal(typeof shared.buildMatchStage, "function");
  assert.equal(typeof shared.buildQueryPipeline, "function");
});
