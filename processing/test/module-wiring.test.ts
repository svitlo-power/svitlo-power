import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ExtDataRepository } from "../src/database/repositories/ext-data.repository.js";
import { ExtDevicesRepository } from "../src/database/repositories/ext-devices.repository.js";
import { PingCheckShadowComparator } from "../src/shadow/ping-check-shadow-comparator.service.js";
import { PingCheckJob } from "../src/ext-device/ping-check.job.js";
import { StationSyncService } from "../src/stations/station-sync.service.js";
import { OutageScheduleFetchJob } from "../src/outages/outage-schedule-fetch.job.js";

/**
 * Static provider-resolution check.
 *
 * Every other test here constructs its subject directly with hand-written
 * fakes, which keeps them fast and database-free — but it also means a provider
 * missing from its module's `imports` still compiles and passes, and only fails
 * when the container starts. That is exactly how `PingCheckShadowComparator`
 * shipped without `RepositoriesModule` in `ShadowModule`: unit tests green,
 * production container dead.
 *
 * A real container test is not an option: `RepositoriesModule` transitively
 * imports `DatabaseModule` and `RedisModule`, both of which connect during
 * `NestFactory.create`, so the graph cannot be built in CI without live
 * infrastructure.
 *
 * So this asserts the static invariant instead: for the module that declares a
 * provider, the modules it imports must transitively provide every class the
 * provider's constructor asks for. That is the rule Nest enforces at startup,
 * checked here without starting anything.
 */

// Resolved from the package root, not `import.meta.dirname`: the test runs
// from `dist/test`, so a relative path would point inside `dist`.
const SRC_DIR = process.env.PROCESSING_SRC_DIR
  ? resolve(process.env.PROCESSING_SRC_DIR)
  : resolve(process.cwd(), "src");

/** Every module class under `src`, keyed by class name. */
function moduleClasses(): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) {
        // The file name is kebab-case (`shadow.module.ts`) while the class is
        // PascalCase (`ShadowModule`), so the class is read from the source.
        const source = readFileSync(path, "utf8");
        for (const match of source.matchAll(
          /export\s+class\s+([A-Z][A-Za-z0-9]*Module)\b/g,
        )) {
          found.set(match[1], path);
        }
      }
    }
  };
  walk(SRC_DIR);
  return found;
}

/**
 * Extracts the body of a top-level array property from a module source.
 *
 * A regex cannot do this: `MongooseModule.forFeature([...])` inside `imports`
 * contains a nested `]`, so a non-greedy match would stop early. Brackets are
 * therefore counted, starting from the property's own `[`.
 */
function arrayBody(source: string, property: string): string | null {
  const start = new RegExp(`${property}:\\s*\\[`).exec(source);
  if (start === null) return null;
  let depth = 0;
  for (let i = start.index + start[0].length - 1; i < source.length; i += 1) {
    const char = source[i];
    if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) return source.slice(start.index + start[0].length, i);
    }
  }
  return null;
}

/** Reads a module file and returns the class names in its `imports` array. */
function importedModuleNames(source: string): string[] {
  const imports = arrayBody(source, "imports");
  if (imports === null) return [];
  // `FooModule`, `MongooseModule.forRootAsync(...)`, `ConfigModule.forRoot(...)`
  // all reduce to their leading identifier.
  return [...imports.matchAll(/\b([A-Z][A-Za-z0-9]*Module)\b/g)].map(
    (match) => match[1],
  );
}

/** Reads a module file and returns the class names in its `providers` array. */
function providedNames(source: string): string[] {
  const providers = arrayBody(source, "providers");
  if (providers === null) return [];
  return [...providers.matchAll(/\b([A-Z][A-Za-z0-9]*)\b/g)].map(
    (match) => match[1],
  );
}

/**
 * Constructor parameter types that are not class providers.
 *
 * Nest resolves these from `@Inject(TOKEN)` symbol tokens or from generic type
 * arguments, none of which appear as a class in a `providers` array. They are
 * skipped rather than modelled: the shape test below pins the full constructor
 * list, so adding one is a visible change rather than a silent gap in coverage.
 */
const NON_CLASS_TOKENS = new Set([
  "ConfigType",
  "RedisClientType",
  "ProcessingLease",
]);

/** Class name -> constructor parameter types, for every source file. */
const constructorCache = new Map<string, string[]>();

/**
 * Parses `constructor(...)` parameter types out of a source file.
 *
 * Only the leading identifier of each parameter is taken, which is the class
 * token Nest resolves. Decorators and `@Inject(...)` tokens are not modelled.
 */
function parseConstructorParams(source: string): string[] {
  const match = /constructor\s*\(([\s\S]*?)\)\s*\{/.exec(source);
  if (match === null) return [];
  const params = match[1];
  const types: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of params) {
    if (char === "<" || char === "(" || char === "{") depth += 1;
    if (char === ">" || char === ")" || char === "}") depth -= 1;
    if (char === "," && depth === 0) {
      types.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  types.push(current);
  return types
    .map((param) => /:\s*([A-Z][A-Za-z0-9]*)/.exec(param)?.[1])
    .filter((type): type is string => type !== undefined);
}

const walkSources = (dir: string): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkSources(path);
    else if (entry.name.endsWith(".ts")) {
      const source = readFileSync(path, "utf8");
      for (const match of source.matchAll(
        /export\s+class\s+([A-Z][A-Za-z0-9]*)/g,
      )) {
        constructorCache.set(match[1], parseConstructorParams(source));
      }
    }
  }
};
walkSources(SRC_DIR);

/** Names a module makes available to its own providers, transitively. */
function resolvableFrom(
  moduleName: string,
  seen = new Set<string>(),
): Set<string> {
  const modules = moduleClasses();
  const result = new Set<string>();
  if (seen.has(moduleName)) return result;
  seen.add(moduleName);

  const path = modules.get(moduleName);
  if (path === undefined) return result;
  const source = readFileSync(path, "utf8");

  // A module's own providers are resolvable inside it.
  for (const name of providedNames(source)) result.add(name);
  // So is everything its imports re-export.
  for (const imported of importedModuleNames(source)) {
    for (const name of resolvableFrom(imported, seen)) result.add(name);
  }
  return result;
}

const SUBJECTS: Array<[string, string[]]> = [
  ["ShadowModule", [PingCheckShadowComparator.name]],
  ["ExtDeviceModule", [PingCheckJob.name]],
  ["StationsModule", [StationSyncService.name]],
  ["OutagesModule", [OutageScheduleFetchJob.name]],
];

for (const [moduleName, providerClasses] of SUBJECTS) {
  test(`${moduleName} imports everything its providers inject`, () => {
    const modules = moduleClasses();
    const source = readFileSync(modules.get(moduleName) as string, "utf8");

    // Guard the guard: the module must actually declare the provider, or this
    // test would pass by asserting nothing about it.
    const declared = providedNames(source);
    for (const provider of providerClasses) {
      assert.ok(
        declared.includes(provider),
        `${moduleName} does not declare ${provider}`,
      );
    }

    const available = resolvableFrom(moduleName);
    for (const provider of providerClasses) {
      for (const dependency of constructorCache.get(provider) ?? []) {
        // Symbol-token and generic dependencies are not class providers; the
        // shape test below pins the full list so this cannot silently widen.
        if (NON_CLASS_TOKENS.has(dependency)) continue;
        assert.ok(
          available.has(dependency),
          `${moduleName} does not make ${dependency} available to ${provider}`,
        );
      }
    }
  });
}

test("the ping check dependencies are the repositories they are given", () => {
  // Pins the constructor shape the static check above relies on: if a
  // dependency is added via `@Inject(token)` instead of a class type, the
  // check would silently stop covering it.
  assert.deepEqual(constructorCache.get(PingCheckShadowComparator.name), [
    "ConfigType",
    "MetricsService",
  ]);
  assert.deepEqual(constructorCache.get(PingCheckJob.name), [
    "ConfigType",
    "ProcessingLease",
    "RedisClientType",
    ExtDevicesRepository.name,
    ExtDataRepository.name,
    "PingCheckShadowComparator",
    "RefreshCoordinator",
    "MetricsService",
  ]);
  assert.deepEqual(constructorCache.get(StationSyncService.name), [
    "ConfigType",
    "StationConnectionsRepository",
    "StationsRepository",
    "MetricsService",
  ]);
  assert.deepEqual(constructorCache.get(OutageScheduleFetchJob.name), [
    "ConfigType",
    "ProcessingLease",
    "RedisClientType",
    "SettingsRepository",
    "OutagesScheduleRepository",
    "RefreshCoordinator",
    "MetricsService",
  ]);
});
