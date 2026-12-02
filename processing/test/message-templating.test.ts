import assert from "node:assert/strict";
import { test } from "node:test";
import { TemplateRenderError } from "../src/messages/templating/sandbox.js";
import {
  generateMessage,
  getSendTimeout,
  getShouldSend,
  type TemplateData,
} from "../src/messages/templating/templating.js";

/**
 * Port of `back-end/tests/app/utils/test_templating.py`.
 *
 * The legacy cases were written against Jinja2 source; each one is restated
 * here as the equivalent JavaScript body, because the *behaviour* the admin UI
 * depends on is the coercion and the error prefix rather than the template
 * syntax.
 */

const logger = { debug() {}, warn() {}, error() {} };

function data(overrides: Partial<TemplateData> = {}): TemplateData {
  return {
    stations: [],
    now: new Date("2026-01-01T00:00:00Z").toISOString(),
    last_sent_time: null,
    ...overrides,
  };
}

/** Asserts the legacy `Error in '<label>' template:` prefix survives. */
async function expectRenderError(
  promise: Promise<unknown>,
  label: string,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof TemplateRenderError);
    assert.ok(
      error.message.startsWith(`Error in '${label}' template: `),
      `unexpected message: ${error.message}`,
    );
    return true;
  });
}

test("generateMessage renders the body with the data argument", async () => {
  const result = await generateMessage(
    "return `Hello ${data.name}`;",
    data({ name: "World" } as Partial<TemplateData>),
    null,
    logger,
  );
  assert.equal(result, "Hello World");
});

test("generateMessage supports multiple substitutions", async () => {
  const result = await generateMessage(
    "return `${data.greeting}, ${data.name}!`;",
    data({ greeting: "Hello", name: "World" } as Partial<TemplateData>),
    null,
    logger,
  );
  assert.equal(result, "Hello, World!");
});

test("generateMessage sees macros declared in template_macros", async () => {
  const result = await generateMessage(
    "return label(data.name);",
    data({ name: "World" } as Partial<TemplateData>),
    "function label(name) { return `Hello, ${name}!`; }",
    logger,
  );
  assert.equal(result, "Hello, World!");
});

test("generateMessage can loop over station data", async () => {
  const result = await generateMessage(
    "return data.items.map((item) => item).join('');",
    data({ items: ["a", "b", "c"] } as Partial<TemplateData>),
    null,
    logger,
  );
  assert.equal(result, "abc");
});

test("generateMessage can branch on a value", async () => {
  const body = "return data.show ? 'visible' : 'hidden';";
  assert.equal(
    await generateMessage(
      body,
      data({ show: true } as Partial<TemplateData>),
      null,
      logger,
    ),
    "visible",
  );
  assert.equal(
    await generateMessage(
      body,
      data({ show: false } as Partial<TemplateData>),
      null,
      logger,
    ),
    "hidden",
  );
});

test("generateMessage reports a runtime failure with the Message prefix", async () => {
  await expectRenderError(
    generateMessage("return data.missing.attr;", data(), null, logger),
    "Message",
  );
});

test("generateMessage reports a syntax failure with the Message prefix", async () => {
  await expectRenderError(
    generateMessage("return ;;; let = ;", data(), null, logger),
    "Message",
  );
});

test("generateMessage renders an empty body as an empty string", async () => {
  assert.equal(await generateMessage("", data(), null, logger), "");
});

test("generateMessage can transform a value", async () => {
  const result = await generateMessage(
    "return data.name.toUpperCase();",
    data({ name: "world" } as Partial<TemplateData>),
    null,
    logger,
  );
  assert.equal(result, "WORLD");
});

test("getSendTimeout truncates toward zero like Python int()", async () => {
  assert.equal(await getSendTimeout("return 300;", data(), null, logger), 300);
  // `int(299.9)` is 299 in Python; `Math.trunc` matches, `Math.round` would not.
  assert.equal(
    await getSendTimeout("return 299.9;", data(), null, logger),
    299,
  );
  assert.equal(
    await getSendTimeout("return -299.9;", data(), null, logger),
    -299,
  );
});

test("getSendTimeout evaluates an expression", async () => {
  assert.equal(
    await getSendTimeout("return 60 * 5;", data(), null, logger),
    300,
  );
});

test("getSendTimeout reads a data value", async () => {
  assert.equal(
    await getSendTimeout(
      "return data.timeout;",
      data({ timeout: 120 } as Partial<TemplateData>),
      null,
      logger,
    ),
    120,
  );
});

test("getSendTimeout reports a failure with the Send timeout prefix", async () => {
  await expectRenderError(
    getSendTimeout("return data.missing;", data(), null, logger),
    "Send timeout",
  );
});

test("getSendTimeout rejects a non-numeric result", async () => {
  await expectRenderError(
    getSendTimeout("return 'abc';", data(), null, logger),
    "Send timeout",
  );
});

test("getShouldSend sends when the template is missing", async () => {
  assert.equal(await getShouldSend(null, data(), null, logger), true);
  assert.equal(await getShouldSend(undefined, data(), null, logger), true);
});

test("getShouldSend compares case-insensitively against true", async () => {
  // A legacy Jinja2 template rendered `True`, so `True` must still send.
  assert.equal(
    await getShouldSend("return 'True';", data(), null, logger),
    true,
  );
  assert.equal(
    await getShouldSend("return 'true';", data(), null, logger),
    true,
  );
  assert.equal(
    await getShouldSend("return 'TRUE';", data(), null, logger),
    true,
  );
  assert.equal(
    await getShouldSend("return 'False';", data(), null, logger),
    false,
  );
});

test("getShouldSend reads a boolean data value", async () => {
  const body = "return data.shouldSend;";
  assert.equal(
    await getShouldSend(
      body,
      data({ shouldSend: true } as Partial<TemplateData>),
      null,
      logger,
    ),
    true,
  );
  assert.equal(
    await getShouldSend(
      body,
      data({ shouldSend: false } as Partial<TemplateData>),
      null,
      logger,
    ),
    false,
  );
});

test("getShouldSend reports a failure with the Should send prefix", async () => {
  await expectRenderError(
    getShouldSend("return data.missing.attr;", data(), null, logger),
    "Should send",
  );
});

test("template_macros cannot shadow a generated function", async () => {
  // A macro declaring the same name must not change what the host calls: the
  // generated declaration is installed last and is non-configurable.
  const macros = "function messageTemplate() { return 'hijacked'; }";
  const result = await generateMessage(
    "return 'real';",
    data(),
    macros,
    logger,
  );
  assert.equal(result, "real");
});

test("template_macros can declare constants and helpers", async () => {
  const macros = [
    "const LABEL = '[grid]';",
    "function label(name) { return `${LABEL} ${name}`; }",
  ].join("\n");
  const result = await generateMessage(
    "return label(data.name);",
    data({ name: "Kyiv" } as Partial<TemplateData>),
    macros,
    logger,
  );
  assert.equal(result, "[grid] Kyiv");
});

test("every evaluation is isolated from the previous one", async () => {
  const macros = "var counter = (globalThis.counter ?? 0) + 1;";
  const first = await generateMessage(
    "return String(counter);",
    data(),
    macros,
    logger,
  );
  const second = await generateMessage(
    "return String(counter);",
    data(),
    macros,
    logger,
  );
  // A fresh runtime per call means the second evaluation cannot see the first.
  assert.equal(first, "1");
  assert.equal(second, "1");
});

test("a runaway template is reported as a timeout", async () => {
  await assert.rejects(
    generateMessage("while (true) {}", data(), null, logger),
    (error: unknown) => {
      assert.ok(error instanceof TemplateRenderError);
      assert.equal(error.kind, "timeout");
      assert.ok(error.message.startsWith("Error in 'Message' template: "));
      return true;
    },
  );
});
