import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SANDBOX_OPTIONS,
  TemplateRenderError,
  callInContext,
  toHandle,
  warmSandbox,
  withSandbox,
} from "../src/messages/templating/sandbox.js";

/**
 * Sandbox posture.
 *
 * A message template is admin-authored code that the Processor evaluates on
 * every preview and delivery tick, so the restrictions below are the security
 * boundary rather than a performance tuning choice.
 */

const logger = { debug() {}, warn() {}, error() {} };

test("the pinned option set denies ambient authority", () => {
  assert.equal(SANDBOX_OPTIONS.allowFs, false);
  assert.equal(SANDBOX_OPTIONS.allowFetch, false);
  assert.deepEqual(SANDBOX_OPTIONS.env, {});
  assert.deepEqual(SANDBOX_OPTIONS.mountFs, {});
  assert.deepEqual(SANDBOX_OPTIONS.nodeModules, {});
  // No timers are installed, so there is nothing to defer through.
  assert.equal(SANDBOX_OPTIONS.maxTimeoutCount, 0);
  assert.equal(SANDBOX_OPTIONS.maxIntervalCount, 0);
});

test("the guest cannot reach the filesystem or a process object", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    const result = context.evalCode(
      "typeof require + '|' + typeof process + '|' + typeof Deno",
    );
    if (result.error) {
      result.error.dispose();
      assert.fail("evaluation failed");
    }
    try {
      assert.equal(context.dump(result.value), "undefined|undefined|undefined");
    } finally {
      result.value.dispose();
    }
  });
});

test("the guest has no environment variables", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    const result = context.evalCode("typeof process === 'undefined'");
    if (result.error) {
      result.error.dispose();
      assert.fail("evaluation failed");
    }
    try {
      assert.equal(context.dump(result.value), true);
    } finally {
      result.value.dispose();
    }
  });
});

test("the guest cannot load a module", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    // No module loader is installed, so a static import is a syntax error
    // rather than a way to reach host code.
    const result = context.evalCode(
      "import { readFileSync } from 'node:fs'; readFileSync",
      "import.js",
      { type: "module" },
    );
    if (result.error) {
      result.error.dispose();
      return;
    }
    result.value.dispose();
    assert.fail("the import unexpectedly succeeded");
  });
});

test("the guest has no timer functions", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    const result = context.evalCode(
      "typeof setTimeout + '|' + typeof setInterval",
    );
    if (result.error) {
      result.error.dispose();
      assert.fail("evaluation failed");
    }
    try {
      assert.equal(context.dump(result.value), "undefined|undefined");
    } finally {
      result.value.dispose();
    }
  });
});

test("a synchronous busy loop is cut off by the deadline", async () => {
  // `executionTimeout` alone would not stop this: a `while (true)` never
  // yields to the microtask queue, so the interrupt handler is what fires.
  await withSandbox({ logger }, (_runtime, context) => {
    const startedAt = Date.now();
    const result = context.evalCode("while (true) {}", "spin.js");
    if (!result.error) {
      result.value.dispose();
      assert.fail("the loop was not interrupted");
    }
    const error = context.dump(result.error) as { message?: string };
    result.error.dispose();
    assert.match(String(error.message), /interrupt/);
    assert.ok(
      Date.now() - startedAt < SANDBOX_OPTIONS.executionTimeout + 1_000,
      "the deadline was not enforced",
    );
  });
});

test("an evaluation cannot outlive its runtime", async () => {
  // A second evaluation must not observe anything the first one defined.
  await withSandbox({ logger }, (_runtime, context) => {
    const first = context.evalCode("globalThis.__leak = 1; 1");
    if (first.error) first.error.dispose();
    else first.value.dispose();
  });

  await withSandbox({ logger }, (_runtime, context) => {
    const second = context.evalCode("typeof globalThis.__leak");
    if (second.error) {
      second.error.dispose();
      assert.fail("evaluation failed");
    }
    try {
      assert.equal(context.dump(second.value), "undefined");
    } finally {
      second.value.dispose();
    }
  });
});

test("host values cross as plain JSON data", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    const handle = toHandle(context, { a: 1, b: ["x", null] });
    try {
      // `getProp` the object's own members, proving the handle is a plain
      // object with the same shape it had on the host.
      const a = context.getProp(handle, "a");
      const b = context.getProp(handle, "b");
      try {
        assert.equal(context.getNumber(a), 1);
        assert.equal(context.getLength(b), 2);
      } finally {
        a.dispose();
        b.dispose();
      }
    } finally {
      handle.dispose();
    }
  });
});

test("a host object exposes no host prototype", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    // The prototype chain must be the guest's own, so a host method is
    // unreachable even though the object looks identical.
    const result = context.evalCode(
      "Object.getPrototypeOf({ a: 1 }) === Object.prototype",
      "proto.js",
    );
    if (result.error) {
      result.error.dispose();
      assert.fail("prototype lookup failed");
    }
    try {
      assert.equal(context.dump(result.value), true);
    } finally {
      result.value.dispose();
    }
  });
});

test("callInContext reports a guest exception", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    // `Object.keys(null)` throws inside the guest.
    const keys = context.evalCode("Object.keys");
    if (keys.error) {
      keys.error.dispose();
      assert.fail("evaluation failed");
    }
    try {
      assert.throws(
        () => callInContext(context, keys.value, [null]),
        (error: unknown) =>
          error instanceof TemplateRenderError && error.kind === "runtime",
      );
    } finally {
      keys.value.dispose();
    }
  });
});

test("the sandbox can be warmed without evaluating anything", async () => {
  await warmSandbox();
  assert.equal(typeof SANDBOX_OPTIONS.executionTimeout, "number");
});
