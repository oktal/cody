import assert from "node:assert/strict";
import { test } from "node:test";
import { search } from "../src/search.ts";
import { createProviderRegistry } from "../src/providers/index.ts";
import { createCodexProvider } from "../src/providers/openai-codex.ts";
import type { SearchRequest } from "../src/types.ts";
import { defaults, done, registry, sdk } from "./fixtures.ts";

function setup(events = [done()]) {
  const mock = sdk(events);
  return {
    mock,
    providers: createProviderRegistry([createCodexProvider(mock.factory)]),
  };
}

test("orchestrates provider with explicit nested default model", async () => {
  const { mock, providers } = setup();
  const value = await search(
    "test",
    defaults,
    registry(),
    undefined,
    undefined,
    providers,
  );
  assert.equal(value.status, "complete");
  assert.equal(mock.requests[0]?.body.model, "gpt-6.1-sol");
});

test("blank queries and unsupported providers fail before auth/SDK", async () => {
  const { mock, providers } = setup();
  await assert.rejects(
    search("  ", defaults, registry(), undefined, undefined, providers),
    /empty/,
  );
  await assert.rejects(
    search("test", defaults, registry(), undefined, undefined, new Map()),
    /Unsupported/,
  );
  assert.equal(mock.options(), undefined);
});

test("already cancelled invocation never resolves auth or creates an SDK", async () => {
  const { mock, providers } = setup();
  await assert.rejects(
    search(
      "test",
      defaults,
      registry(),
      AbortSignal.abort(),
      undefined,
      providers,
    ),
    { name: "AbortError" },
  );
  assert.equal(mock.options(), undefined);
});

for (const cancel of [false, true]) {
  test(`${cancel ? "cancellation" : "total timeout"} covers auth refresh; late completion cannot send request`, async () => {
    const { mock, providers } = setup();
    const models = registry();
    let completeAuth:
      | ((
          value: Awaited<ReturnType<typeof models.getApiKeyAndHeaders>>,
        ) => void)
      | undefined;
    models.getApiKeyAndHeaders = () =>
      new Promise((resolve) => {
        completeAuth = resolve;
      });
    const controller = new AbortController();
    const pending = search(
      "test",
      { ...defaults, timeoutMs: cancel ? 1000 : 10 },
      models,
      controller.signal,
      undefined,
      providers,
    );
    if (cancel) controller.abort();
    await assert.rejects(
      pending,
      cancel ? { name: "AbortError" } : /timed out/,
    );
    completeAuth?.({ ok: true, apiKey: "late-secret" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(mock.options(), undefined);
  });
}

for (const cancel of [false, true]) {
  test(`${cancel ? "cancellation" : "timeout"} aborts SDK streaming and suppresses later progress`, async () => {
    let request: SearchRequest | undefined;
    let updates = 0;
    const provider = {
      id: "openai-codex",
      async search(input: SearchRequest): Promise<never> {
        request = input;
        input.onProgress?.({
          searchCalls: 0,
          successfulSearchCalls: 0,
          queries: [],
          pageActions: 0,
          activity: "started",
        });
        return new Promise((_resolve, reject) =>
          input.signal.addEventListener(
            "abort",
            () => {
              input.onProgress?.({
                searchCalls: 0,
                successfulSearchCalls: 0,
                queries: [],
                pageActions: 0,
                activity: "late",
              });
              reject(input.signal.reason);
            },
            { once: true },
          ),
        );
      },
    };
    const controller = new AbortController();
    const pending = search(
      "test",
      { ...defaults, timeoutMs: cancel ? 1000 : 10 },
      registry(),
      controller.signal,
      () => {
        updates++;
      },
      createProviderRegistry([provider]),
    );
    if (cancel) controller.abort();
    await assert.rejects(
      pending,
      cancel ? { name: "AbortError" } : /timed out/,
    );
    assert.equal(request?.signal.aborted, true);
    assert.equal(updates, 1);
  });
}

test("SDK request receives cancellation signal and ends waiting for events", async () => {
  let sdkSignal: AbortSignal | undefined;
  const provider = createCodexProvider(() => ({
    responses: {
      async create(_body, { signal }) {
        sdkSignal = signal;
        return (async function* () {
          await new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            }),
          );
          yield done() as never;
        })();
      },
    },
  }));
  await assert.rejects(
    search(
      "test",
      { ...defaults, timeoutMs: 10 },
      registry(),
      undefined,
      undefined,
      createProviderRegistry([provider]),
    ),
    /timed out/,
  );
  assert.equal(sdkSignal?.aborted, true);
});

test("provider registry is neutral and rejects duplicate IDs", () => {
  const provider = createCodexProvider();
  assert.equal(createProviderRegistry([provider]).get(provider.id), provider);
  assert.throws(
    () => createProviderRegistry([provider, provider]),
    /Duplicate/,
  );
});
