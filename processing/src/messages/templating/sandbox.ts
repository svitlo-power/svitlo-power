import {
  QuickJSContext,
  QuickJSHandle,
  QuickJSRuntime,
  QuickJSWASMModule,
  getQuickJS,
  shouldInterruptAfterDeadline,
} from "quickjs-emscripten";

import { isTemplateRequest } from "../generator/requests.js";

/**
 * Sandboxed evaluation of admin-authored message templates.
 *
 * A message template is **untrusted code**: an admin writes it, it is stored in
 * MongoDB, and the Processor evaluates it on every preview and every delivery
 * tick. The sandbox is therefore part of the security posture, not a tuning
 * knob — the option set in {@link SANDBOX_OPTIONS} is pinned, documented in
 * `processing/README.md` and `.env.sample`, and changing it is a security
 * change rather than a configuration one.
 *
 * Three properties matter:
 *
 * - **No ambient authority.** No filesystem, no network, no environment
 *   variables, no module loader, no timers. `console` is the only host
 *   function installed and it only forwards to the service logger.
 * - **A fresh runtime per evaluation.** Nothing a template does survives into
 *   the next evaluation, so one message cannot influence another.
 * - **A deadline a busy loop cannot escape.** `executionTimeout` alone is not
 *   enough: a synchronous `while (true)` never yields to the microtask queue,
 *   so the runtime also installs {@link shouldInterruptAfterDeadline}, which
 *   QuickJS calls while the interpreter runs.
 */

/**
 * Pinned sandbox limits.
 *
 * `allowFs`, `allowFetch`, `env`, `mountFs`, `nodeModules` and the timer counts
 * describe capabilities quickjs-emscripten does **not** grant in the first
 * place: the guest has no syscalls, no module loader and no timer functions.
 * They are spelled out here so the posture is auditable in one place and any
 * future change to the host wiring has to revisit them consciously.
 */
export const SANDBOX_OPTIONS = {
  /** No filesystem access. */
  allowFs: false,
  /** No network access. */
  allowFetch: false,

  /** No environment variables. */
  env: {},

  /** No external files or custom modules. */
  mountFs: {},
  nodeModules: {},

  /** Resource restrictions. */
  executionTimeout: 2_000,
  memoryLimit: 32 * 1024 * 1024,
  maxStackSize: 1024 * 1024,

  /**
   * Zero because no timer functions are installed. Deferring work is only
   * possible through a host function, which is the one place a deadline can be
   * enforced.
   */
  maxTimeoutCount: 0,
  maxIntervalCount: 0,
} as const;

/** Why a render failed. `timeout` is separated so a runaway is reportable. */
export type RenderErrorKind = "syntax" | "runtime" | "timeout";

/** Message-template evaluation failure. */
export class TemplateRenderError extends Error {
  constructor(
    message: string,
    readonly kind: RenderErrorKind,
    /**
     * Whether `message` already carries the legacy `Error in '…' template:`
     * prefix. Set by the templating layer so a re-wrap cannot double-prefix.
     */
    readonly carriesPrefix = false,
  ) {
    super(message);
    this.name = "TemplateRenderError";
  }
}

export interface SandboxLogger {
  debug(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface SandboxOptions {
  logger: SandboxLogger;
}

/**
 * Loads the QuickJS WebAssembly module once and reuses it.
 *
 * The module holds no per-evaluation state: each evaluation gets a fresh
 * runtime and context from it, which is what isolates one message from the
 * next while avoiding a WASM instantiation per render.
 */
let modulePromise: Promise<QuickJSWASMModule> | null = null;

function getModule(): Promise<QuickJSWASMModule> {
  if (modulePromise === null) {
    modulePromise = getQuickJS();
  }
  return modulePromise;
}

/**
 * Warms the WebAssembly module so the first preview does not pay the
 * instantiation cost inside a request.
 */
export async function warmSandbox(): Promise<void> {
  await getModule();
}

/**
 * Runs `evaluate` against a fresh runtime and disposes everything afterwards.
 *
 * The `finally` matters: a template that throws must not leak a runtime, and
 * the runtime is the only resource the sandbox owns.
 */
export async function withSandbox<T>(
  options: SandboxOptions,
  evaluate: (
    runtime: QuickJSRuntime,
    context: QuickJSContext,
  ) => Promise<T> | T,
): Promise<T> {
  const quickjs = await getModule();
  const runtime = quickjs.newRuntime();
  // Belt and braces: the same deadline is handed to each `evalCode`. The
  // runtime-level handler is what makes it effective for a busy loop, which
  // never returns to the job queue where an eval-scoped check would run.
  runtime.setInterruptHandler(
    shouldInterruptAfterDeadline(Date.now() + SANDBOX_OPTIONS.executionTimeout),
  );
  runtime.setMemoryLimit(SANDBOX_OPTIONS.memoryLimit);
  runtime.setMaxStackSize(SANDBOX_OPTIONS.maxStackSize);

  const context = runtime.newContext();
  installConsole(context, options.logger);

  try {
    return await evaluate(runtime, context);
  } finally {
    context.dispose();
    runtime.dispose();
  }
}

/**
 * Installs `console`, the only host function a template can reach.
 *
 * Each method is an arrow wrapper rather than a detached method reference:
 * quickjs-emscripten reads `owner` off the callback's receiver, so passing
 * `logger.debug` straight through leaves that receiver undefined and the call
 * fails inside the guest.
 */
function installConsole(context: QuickJSContext, logger: SandboxLogger): void {
  const consoleHandle = context.newObject();
  try {
    const methods = [
      ["log", logger.debug],
      ["warn", logger.warn],
      ["error", logger.error],
    ] as const;
    for (const [method, log] of methods) {
      const fn = context.newFunction(method, (...args: QuickJSHandle[]) => {
        log(...args.map((arg) => context.dump(arg)));
      });
      context.setProp(consoleHandle, method, fn);
      fn.dispose();
    }
    context.setProp(context.global, "console", consoleHandle);
  } finally {
    consoleHandle.dispose();
  }
}

/**
 * Converts a host value into a guest handle.
 *
 * Plain data crosses as JSON, embedded as a *literal* in the evaluated source
 * rather than passed through a host function: a host callback receiving a
 * handle has to read `owner` off its receiver, which is a sharp edge that is
 * easy to get wrong, and data does not need a callback at all.
 *
 * Functions are the exception. The generator binds the six request methods
 * (`get_average`, `get_ext_grid_state`, …) directly onto each station entry,
 * and `JSON.stringify` silently drops them — which is what made a template
 * fail with `TypeError: not a function` even though the host had bound the
 * method correctly. A bound method is a closure over host state, so it is
 * installed as a real host function that resolves the request and returns the
 * value.
 *
 * The authority that grants is deliberate and bounded: a bound method closes
 * over the request context, so it can only resolve the request it was built
 * for. It exposes no host object, no prototype and no ambient capability, and
 * the guest still cannot enumerate or construct anything it was not handed.
 */
export function toHandle(
  context: QuickJSContext,
  value: unknown,
): QuickJSHandle {
  if (value === null) return context.null;
  if (value === undefined) return context.undefined;
  if (typeof value === "number") return context.newNumber(value);
  if (typeof value === "boolean") return value ? context.true : context.false;
  if (typeof value === "string") return context.newString(value);
  if (typeof value === "function") {
    return toFunctionHandle(context, value as (...args: unknown[]) => unknown);
  }
  // An unresolved request crosses as `0`, exactly as the Python
  // `NumericTemplateRequest` dunders did: a template that reads a value during
  // the Collect pass must not see the request object.
  if (isTemplateRequest(value)) return context.newNumber(0);

  const literal = JSON.stringify(JSON.stringify(value));
  const result = context.evalCode(`JSON.parse(${literal})`, "host-value.js");
  if (result.error) {
    const error = context.dump(result.error);
    result.error.dispose();
    throw new TemplateRenderError(formatError(error), "runtime");
  }
  try {
    return attachMethods(context, result.value, value);
  } catch (error) {
    result.value.dispose();
    throw error;
  }
}

/**
 * Copies a host object's function properties onto the guest handle.
 *
 * `JSON.parse` has already dropped them, so they are re-attached here as host
 * functions. Only own enumerable function properties are copied: the request
 * methods the generator binds are own properties, and copying the prototype
 * chain would hand the guest host behaviour it was never given.
 */
function attachMethods(
  context: QuickJSContext,
  handle: QuickJSHandle,
  value: unknown,
): QuickJSHandle {
  if (typeof value !== "object" || value === null) return handle;

  const host = value as Record<string, unknown>;
  for (const key of Object.keys(host)) {
    const member = host[key];
    if (typeof member !== "function") continue;

    const fn = toFunctionHandle(
      context,
      member as (...args: unknown[]) => unknown,
    );
    context.setProp(handle, key, fn);
    fn.dispose();
  }

  // Recurse into nested plain objects and arrays so bound request methods
  // on stations[] elements (and any deeper nesting) are re-attached too.
  for (const key of Object.keys(host)) {
    const member = host[key];
    if (member === null || typeof member !== "object") continue;
    const nested = context.getProp(handle, key);
    try {
      attachMethods(context, nested, member);
    } finally {
      nested.dispose();
    }
  }
  return handle;
}

/**
 * Installs a host function as a guest-callable handle.
 *
 * The wrapper is an arrow function for the same reason `installConsole` uses
 * one: quickjs-emscripten reads `owner` off the callback's receiver, so a
 * detached method reference leaves that receiver undefined.
 *
 * The returned handle is disposed by the caller once the guest object holds
 * its own reference; the guest keeps the function alive for as long as it can
 * reach it.
 */
function toFunctionHandle(
  context: QuickJSContext,
  fn: (...args: unknown[]) => unknown,
): QuickJSHandle {
  return context.newFunction("__svitloHostCall", (...args: QuickJSHandle[]) => {
    const values = args.map((arg) => context.dump(arg));
    return toHandle(context, unwrapResolvedValue(fn(...values)));
  });
}

/**
 * Unwraps the generator's resolved-value wrapper before it crosses.
 *
 * `ResolvedValue` exists on the host so a request result can take part in
 * arithmetic and comparisons; in the guest the value itself has to be the
 * number, because a host object would stringify as `[object Object]` and turn
 * `station.get_average(…)` into a silent `NaN` rather than a number.
 */
function unwrapResolvedValue(value: unknown): unknown {
  if (typeof value === "object" && value !== null && "value" in value) {
    return (value as { value: unknown }).value;
  }
  return value;
}

/** Reads a global function by name, or throws when it is not callable. */
export function getGlobalFunction(
  context: QuickJSContext,
  name: string,
): QuickJSHandle {
  const handle = context.getProp(context.global, name);
  if (context.typeof(handle) !== "function") {
    handle.dispose();
    throw new TemplateRenderError(`\`${name}\` is not a function`, "runtime");
  }
  return handle;
}

/**
 * Calls a guest function with `args` and returns the dumped result.
 *
 * The generated template functions are *called* rather than evaluated: the
 * macros are prepended as declarations, so evaluating the source only defines
 * them.
 */
export function callInContext(
  context: QuickJSContext,
  fn: QuickJSHandle,
  args: unknown[],
): unknown {
  const argHandles = args.map((arg) => toHandle(context, arg));
  try {
    const result = context.callFunction(fn, context.undefined, ...argHandles);
    if (result.error) {
      const error = context.dump(result.error);
      result.error.dispose();
      throw new TemplateRenderError(formatError(error), classify(error));
    }
    try {
      return context.dump(result.value);
    } finally {
      result.value.dispose();
    }
  } finally {
    for (const handle of argHandles) handle.dispose();
  }
}

export function classify(error: unknown): RenderErrorKind {
  if (error instanceof TemplateRenderError) return error.kind;
  const kind =
    typeof error === "object" && error !== null
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  // QuickJS reports an interrupt as `InternalError: interrupted`.
  if (kind === "InternalError") return "timeout";
  if (kind === "SyntaxError") return "syntax";
  return "runtime";
}

export function formatError(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null) {
    const { name, message } = error as { name?: unknown; message?: unknown };
    const text = [name, message].filter(Boolean).join(": ");
    if (text) return text;
  }
  return String(error);
}
