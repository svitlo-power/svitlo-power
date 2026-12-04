import {
  TemplateRenderError,
  callInContext,
  classify,
  formatError,
  getGlobalFunction,
  withSandbox,
  type SandboxLogger,
} from "./sandbox.js";

/**
 * Port of `back-end/app/utils/templating.py`.
 *
 * The legacy module rendered Jinja2 templates; here the message fields are
 * JavaScript source. The host generates the three functions with fixed
 * signatures and prepends `template_macros` verbatim, so a message supplies
 * only a body:
 *
 * ```js
 * // template_macros
 * function label(name) { return `[${name}]`; }
 *
 * // should_send_template
 * return data.station.current.battery_soc < 20;
 *
 * // timeout_template
 * return 300;
 *
 * // message_template
 * return `${label(data.station.name)}: ${data.station.current.battery_soc}%`;
 * ```
 *
 * Because macros are code rather than data they can declare functions,
 * constants and helpers, and every template evaluated in the same sandbox sees
 * them — the equivalent of what `_create_template` did when it copied a macro
 * module's public names into the Jinja2 globals.
 *
 * The coercion and failure behaviour is preserved exactly, because the admin UI
 * and the delivery job depend on it:
 *
 * - `timeoutTemplate` is truncated toward zero like Python's `int()`.
 * - `shouldSendTemplate` compares the rendered value case-insensitively against
 *   `true`, so a legacy `True` still sends. A missing template sends.
 * - Every failure raises with the same `Error in '…' template: …` prefix the
 *   legacy route surfaced as a 500.
 */

const MESSAGE_FUNCTION = "messageTemplate";
const SHOULD_SEND_FUNCTION = "shouldSendTemplate";
const TIMEOUT_FUNCTION = "timeoutTemplate";

/**
 * Signatures the host generates. A message supplies only the body.
 *
 * `template_macros` is prepended into the same scope, so a macro could
 * otherwise shadow a generated function and silently change what the host
 * calls. The generated declaration is installed last with
 * `configurable: false`, which makes it authoritative even when a macro
 * declared the same name.
 */
const GENERATED_SIGNATURES: Record<string, string> = {
  [MESSAGE_FUNCTION]: "(stations, station, data)",
  [SHOULD_SEND_FUNCTION]: "(stations, station, data)",
  [TIMEOUT_FUNCTION]: "(stations, station, data)",
};

/** Template data as the guest sees it. */
export interface TemplateData {
  stations: unknown[];
  station?: unknown;
  now: string;
  /** ISO timestamp, or null when the message has never been sent. */
  last_sent_time: string | null;
  timeout?: number;
  [key: string]: unknown;
}

export type TemplateLogger = SandboxLogger;

/**
 * Builds the source evaluated in the sandbox.
 *
 * Macros come first so they can declare anything the bodies use; the generated
 * function comes last so it wins.
 */
function buildSource(macros: string, body: string, name: string): string {
  return [
    "(function () {",
    macros,
    `function ${name}${GENERATED_SIGNATURES[name]} {`,
    body,
    "\n}",
    `Object.defineProperty(globalThis, ${JSON.stringify(name)}, {`,
    `  value: ${name},`,
    "  configurable: false,",
    "  writable: false,",
    "  enumerable: true,",
    "});",
    "})()",
  ].join("\n");
}

/**
 * Renders one template function inside a fresh sandbox.
 *
 * A fresh runtime per call is deliberate: the Collect/Resolve flow evaluates
 * the same template several times, and no state may leak between those
 * evaluations or between messages.
 */
async function render(
  logger: TemplateLogger,
  macros: string | undefined,
  body: string,
  name: string,
  data: TemplateData,
): Promise<unknown> {
  const stations = data.stations ?? [];
  const station = data.station ?? null;
  const source = buildSource(macros ?? "", body, name);

  return withSandbox({ logger }, (_runtime, context) => {
    // The runtime-level interrupt handler installed by `withSandbox` is what
    // enforces the deadline; `evalCode` inherits it.
    const result = context.evalCode(source, `${name}.js`, { type: "global" });
    if (result.error) {
      const error = context.dump(result.error);
      result.error.dispose();
      throw asRenderError(error, name);
    }
    result.value.dispose();

    const fn = getGlobalFunction(context, name);
    try {
      return callInContext(context, fn, [stations, station, data]);
    } finally {
      fn.dispose();
    }
  }).catch((error: unknown) => {
    // `callInContext` raises without the legacy prefix; the prefix is part of
    // the contract, so it is applied here rather than at each call site.
    if (error instanceof TemplateRenderError && error.carriesPrefix !== true) {
      throw asRenderError(error, name);
    }
    throw error;
  });
}

/**
 * Wraps a guest error with the legacy `Error in '…' template:` prefix.
 *
 * The prefix is part of the contract: the legacy route returned it as the 500
 * detail and the admin UI shows it verbatim.
 */
function asRenderError(error: unknown, name: string): TemplateRenderError {
  const label =
    name === MESSAGE_FUNCTION
      ? "Message"
      : name === SHOULD_SEND_FUNCTION
        ? "Should send"
        : "Send timeout";
  return new TemplateRenderError(
    `Error in '${label}' template: ${formatError(error)}`,
    classify(error),
    true,
  );
}

/** `messageTemplate` → rendered string. */
export async function generateMessage(
  template: string,
  data: TemplateData,
  templateMacros: string | null | undefined,
  logger: TemplateLogger,
): Promise<string> {
  const rendered = await render(
    logger,
    templateMacros ?? undefined,
    template,
    MESSAGE_FUNCTION,
    data,
  );
  return rendered === null || rendered === undefined ? "" : String(rendered);
}

/**
 * `timeoutTemplate` → `int()`, truncating toward zero.
 *
 * `Math.trunc` matches Python's `int()` for both signs, unlike `Math.floor`.
 */
export async function getSendTimeout(
  template: string,
  data: TemplateData,
  templateMacros: string | null | undefined,
  logger: TemplateLogger,
): Promise<number> {
  const rendered = await render(
    logger,
    templateMacros ?? undefined,
    template,
    TIMEOUT_FUNCTION,
    data,
  );
  const value = Number(rendered);
  if (!Number.isFinite(value)) {
    // Python's `int("abc")` raises, which the legacy route reported as a
    // render failure rather than as a zero timeout.
    throw new TemplateRenderError(
      `Error in 'Send timeout' template: cannot convert ${JSON.stringify(rendered)} to a number`,
      "runtime",
    );
  }
  return Math.trunc(value);
}

/**
 * `shouldSendTemplate` → boolean.
 *
 * A missing template sends. Otherwise the rendered value is compared
 * case-insensitively against `true`, so a legacy `True` still sends. The
 * comparison does not trim, exactly as the legacy
 * `result.lower().capitalize() == "True"` did.
 */
export async function getShouldSend(
  template: string | null | undefined,
  data: TemplateData,
  templateMacros: string | null | undefined,
  logger: TemplateLogger,
): Promise<boolean> {
  if (template === null || template === undefined) return true;

  const rendered = await render(
    logger,
    templateMacros ?? undefined,
    template,
    SHOULD_SEND_FUNCTION,
    data,
  );
  if (rendered === null || rendered === undefined) return false;
  return String(rendered).toLowerCase() === "true";
}
