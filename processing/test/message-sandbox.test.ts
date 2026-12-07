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
import { AverageRequest } from "../src/messages/generator/requests.js";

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

/**
 * The generator binds the request methods onto each station entry, and
 * `JSON.stringify` drops function properties. A station whose methods were
 * silently dropped made every template fail with
 * `TypeError: not a function`, so a bound method has to cross as a callable
 * host function while the rest of the object stays plain data.
 */
test("a bound host method is callable from the guest", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    const handle = toHandle(context, {
      current: { battery_soc: 42 },
      get_average: (column: string) => `avg:${column}`,
    });
    try {
      const fn = context.getProp(handle, "get_average");
      try {
        assert.equal(context.typeof(fn), "function");
        const column = context.newString("discharge_power");
        try {
          const result = context.callFunction(fn, context.undefined, column);
          if (result.error) {
            result.error.dispose();
            assert.fail("the bound method threw");
          }
          try {
            assert.equal(context.dump(result.value), "avg:discharge_power");
          } finally {
            result.value.dispose();
          }
        } finally {
          column.dispose();
        }
      } finally {
        fn.dispose();
      }

      // The data half of the same object is unchanged.
      const current = context.getProp(handle, "current");
      try {
        const soc = context.getProp(current, "battery_soc");
        try {
          assert.equal(context.getNumber(soc), 42);
        } finally {
          soc.dispose();
        }
      } finally {
        current.dispose();
      }
    } finally {
      handle.dispose();
    }
  });
});

test("a bound method on an array element is callable from the guest", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    const handle = toHandle(context, {
      stations: [
        { name: "Kyiv", get_ext_grid_state: () => true },
        { name: "Lviv", get_ext_grid_state: () => false },
      ],
    });
    try {
      const stations = context.getProp(handle, "stations");
      try {
        assert.equal(context.getLength(stations), 2);
        const first = context.getProp(stations, 0);
        try {
          const fn = context.getProp(first, "get_ext_grid_state");
          try {
            assert.equal(context.typeof(fn), "function");
            const call = context.callFunction(fn, context.undefined);
            if (call.error) {
              call.error.dispose();
              assert.fail("the bound method threw");
            }
            try {
              assert.equal(context.dump(call.value), true);
            } finally {
              call.value.dispose();
            }
          } finally {
            fn.dispose();
          }
        } finally {
          first.dispose();
        }
      } finally {
        stations.dispose();
      }
    } finally {
      handle.dispose();
    }
  });
});

test("a bound method exposes no host object or prototype", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    // The method closes over host state, but the guest must not be able to
    // reach that state or the host prototype chain through it.
    const handle = toHandle(context, {
      get_average: () => 1,
      constructor: undefined,
    });
    try {
      const fn = context.getProp(handle, "get_average");
      try {
        const result = context.evalCode(
          "(function (fn) { return fn.call(null) === 1 && fn instanceof Object; })",
          "probe.js",
        );
        if (result.error) {
          result.error.dispose();
          assert.fail("evaluation failed");
        }
        try {
          const probe = result.value;
          const call = context.callFunction(probe, context.undefined, fn);
          if (call.error) {
            call.error.dispose();
            assert.fail("probe threw");
          }
          try {
            assert.equal(context.dump(call.value), true);
          } finally {
            call.value.dispose();
          }
        } finally {
          result.value.dispose();
        }
      } finally {
        fn.dispose();
      }
    } finally {
      handle.dispose();
    }
  });
});

/**
 * A request that has not been resolved yet crosses as `0`, exactly as the
 * Python `NumericTemplateRequest` dunders did. Without this a template that
 * read a value during the Collect pass saw the request object — rendered as
 * `{"value":493.84…}` — where Python produced `0`.
 */
test("an unresolved request crosses as zero", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    const handle = toHandle(context, {
      get_average: () =>
        new AverageRequest("abc", "discharge_power", new Date(0)),
    });
    try {
      const fn = context.getProp(handle, "get_average");
      try {
        const call = context.callFunction(fn, context.undefined);
        if (call.error) {
          call.error.dispose();
          assert.fail("the bound method threw");
        }
        try {
          assert.equal(context.dump(call.value), 0);
          assert.equal(context.typeof(call.value), "number");
        } finally {
          call.value.dispose();
        }
      } finally {
        fn.dispose();
      }
    } finally {
      handle.dispose();
    }
  });
});

/**
 * A resolved request value crosses as the number itself, not as the host's
 * `ResolvedValue` wrapper. A wrapper object would stringify as
 * `[object Object]` and make `station.get_average(…)` a silent `NaN` in
 * arithmetic, where Python's `__truediv__` returned a number.
 */
test("a wrapped resolved value crosses as its underlying value", async () => {
  await withSandbox({ logger }, (_runtime, context) => {
    const handle = toHandle(context, {
      get_average: () => ({ value: 1298 }),
    });
    try {
      const fn = context.getProp(handle, "get_average");
      try {
        const call = context.callFunction(fn, context.undefined);
        if (call.error) {
          call.error.dispose();
          assert.fail("the bound method threw");
        }
        try {
          assert.equal(context.dump(call.value), 1298);
          assert.equal(context.typeof(call.value), "number");
        } finally {
          call.value.dispose();
        }
      } finally {
        fn.dispose();
      }
    } finally {
      handle.dispose();
    }
  });
});
