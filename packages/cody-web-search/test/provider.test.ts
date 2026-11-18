import assert from "node:assert/strict";
import { test } from "node:test";
import OpenAI from "openai";
import {
  codexBaseUrl,
  createCodexProvider,
  resolveModel,
  webUrl,
  type ClientFactory,
} from "../src/providers/openai-codex.ts";
import type { SearchProgress, SearchRegistry } from "../src/types.ts";
import { call, done, item, message, registry, sdk, token } from "./fixtures.ts";

function run(events: object[], models = registry()) {
  const mock = sdk(events);
  const updates: SearchProgress[] = [];
  return {
    mock,
    updates,
    result: createCodexProvider(mock.factory).search({
      query: "only this query",
      model: undefined,
      registry: models,
      signal: new AbortController().signal,
      onProgress: (progress) => updates.push(progress),
    }),
  };
}

test("SDK receives query only, required native search, Codex URL/headers and fresh registry auth", async () => {
  let authCalls = 0;
  const models = registry();
  models.getApiKeyAndHeaders = async () => {
    authCalls++;
    return { ok: true, apiKey: token, headers: { "X-Provider": "kept" } };
  };
  const execution = run([item(call(), "added"), item(call()), done()], models);
  const result = await execution.result;
  assert.equal(result.status, "complete");
  assert.equal(authCalls, 1);
  const request = execution.mock.requests[0]!;
  assert.deepEqual(request.body.input, [
    {
      role: "user",
      content: [{ type: "input_text", text: "only this query" }],
    },
  ]);
  assert.deepEqual(request.body.tools, [{ type: "web_search" }]);
  assert.equal(request.body.tool_choice, "required");
  assert.deepEqual(request.body.include, ["web_search_call.action.sources"]);
  assert.equal(request.body.stream, true);
  assert.equal(request.body.store, false);
  assert.equal(request.body.previous_response_id, undefined);
  const options = execution.mock.options()!;
  assert.equal(options.baseURL, "https://chatgpt.com/backend-api/codex");
  assert.equal(options.maxRetries, 0);
  const headers = new Headers(options.defaultHeaders as Record<string, string>);
  assert.equal(headers.get("authorization"), `Bearer ${token}`);
  assert.equal(headers.get("chatgpt-account-id"), "account");
  assert.equal(headers.get("originator"), "pi");
  assert.equal(headers.get("OpenAI-Beta"), "responses=experimental");
  assert.equal(headers.get("x-provider"), "kept");
  assert.equal(result.progress.searchCalls, 1);
  assert.equal(result.progress.successfulSearchCalls, 1);
  assert.deepEqual(result.progress.queries, ["real query"]);
  assert.equal(
    result.findings[0]?.citations[0]?.url,
    "https://example.org/evidence",
  );
  assert.deepEqual(
    result.discovered.map((source) => source.url),
    ["https://example.org/discovered"],
  );
  assert.ok(
    execution.updates.some((update) => update.activity.includes("real query")),
  );
});

test("tracks multi-query search and page actions separately without double counting", async () => {
  const search = call("s", {
    type: "search",
    queries: ["one", "two"],
    query: "one",
  });
  const open = call("o", {
    type: "open_page",
    url: "https://example.org/page",
  });
  const find = call("f", {
    type: "find_in_page",
    url: "https://example.org/page",
    pattern: "needle",
  });
  const { result } = run([
    item(search, "added"),
    item(search),
    item(open),
    item(find),
    done([search, open, find, message()]),
  ]);
  const value = await result;
  assert.equal(value.status, "complete");
  assert.equal(value.progress.searchCalls, 1);
  assert.equal(value.progress.pageActions, 2);
  assert.deepEqual(value.progress.queries, ["one", "two"]);
});

for (const [name, events, status] of [
  ["answer without search", [done([message()])], "no-search"],
  [
    "only page open",
    [
      done([
        call("page", { type: "open_page", url: "https://example.org" }),
        message(),
      ]),
    ],
    "no-search",
  ],
  [
    "status event alone",
    [
      { type: "response.web_search_call.completed", item_id: "s" },
      done([message()]),
    ],
    "no-search",
  ],
  [
    "search failed despite completed response",
    [done([call("s", { type: "search" }, "failed"), message()])],
    "incomplete",
  ],
  [
    "search unfinished",
    [done([call("s", { type: "search" }, "searching"), message()])],
    "incomplete",
  ],
  [
    "incomplete response",
    [done([call(), message()], "incomplete")],
    "incomplete",
  ],
  ["failed response", [done([call(), message()], "failed")], "error"],
  [
    "completed event with wrong status",
    [
      {
        type: "response.completed",
        response: { status: "in_progress", output: [call(), message()] },
      },
    ],
    "incomplete",
  ],
  [
    "disconnected after output",
    [item(call()), item(message())],
    "disconnected",
  ],
  ["empty stream", [], "disconnected"],
  [
    "explicit error",
    [item(call()), { type: "error", message: "secret backend body" }],
    "error",
  ],
  ["empty findings", [done([call()])], "incomplete"],
] as const) {
  test(name, async () => {
    const { result } = run([...events]);
    const value = await result;
    assert.equal(value.status, status);
    assert.match(value.warnings.join(" "), /not treat this as a successful/);
    assert.ok(!JSON.stringify(value).includes("secret backend body"));
  });
}

test("missing auth, refresh failure and invalid account ID never invoke SDK", async () => {
  for (const auth of [
    { ok: false, error: "secret auth diagnostic" },
    { ok: true },
    { ok: true, apiKey: "not-a-jwt" },
  ] as const) {
    const models = registry();
    models.getApiKeyAndHeaders = async () => auth;
    const mock = sdk([]);
    await assert.rejects(
      createCodexProvider(mock.factory).search({
        query: "test",
        model: undefined,
        registry: models,
        signal: new AbortController().signal,
        onProgress: undefined,
      }),
      (error: unknown) =>
        error instanceof Error &&
        /auth|credential/i.test(error.message) &&
        !error.message.includes("secret"),
    );
    assert.equal(mock.options(), undefined);
  }
});

test("uses refreshed token and respects resolved auth headers/base URL", async () => {
  const models = registry();
  models.getApiKeyAndHeaders = async () => ({
    ok: true,
    headers: {
      Authorization: "Bearer refreshed",
      "ChatGPT-Account-Id": "provided",
    },
    baseUrl: "https://proxy.example/codex/responses",
  });
  const mock = run([done()], models);
  await mock.result;
  assert.equal(mock.mock.options()?.apiKey, "refreshed");
  assert.equal(mock.mock.options()?.baseURL, "https://proxy.example/codex");
});

for (const status of [401, 429, 500]) {
  test(`safe SDK HTTP ${status} diagnostics`, async () => {
    const factory: ClientFactory = () => ({
      responses: {
        async create() {
          throw new OpenAI.APIError(
            status,
            { message: "SECRET" },
            "SECRET",
            new Headers(),
          );
        },
      },
    });
    const result = await createCodexProvider(factory).search({
      query: "x",
      model: undefined,
      registry: registry(),
      signal: new AbortController().signal,
      onProgress: undefined,
    });
    assert.equal(result.status, "error");
    assert.match(result.warnings.join(" "), new RegExp(`HTTP ${status}`));
    if (status === 401) assert.match(result.warnings.join(" "), /Pi's \/login/);
    if (status === 429) assert.match(result.warnings.join(" "), /rate limit/);
    assert.ok(!JSON.stringify(result).includes("SECRET"));
  });
}

for (const code of ["model_not_found", "SECRET_UNKNOWN_CODE"]) {
  test(`model support guidance only for whitelisted SDK code ${code}`, async () => {
    let attempts = 0;
    const factory: ClientFactory = () => ({
      responses: {
        async create() {
          attempts++;
          throw new OpenAI.APIError(
            400,
            { code, message: "SECRET_BACKEND_BODY", param: "SECRET_PARAM" },
            "SECRET_BACKEND_BODY",
            new Headers(),
          );
        },
      },
    });
    const value = await createCodexProvider(factory).search({
      query: "test",
      model: undefined,
      registry: registry(),
      signal: new AbortController().signal,
      onProgress: undefined,
    });
    assert.equal(value.status, "error");
    assert.match(value.warnings.join(" "), /HTTP 400/);
    if (code === "model_not_found") {
      assert.match(value.warnings.join(" "), /model_not_found/);
      assert.match(value.warnings.join(" "), /providers.openai-codex.model/);
      assert.match(
        value.warnings.join(" "),
        /does not guarantee account support/,
      );
    } else {
      assert.ok(!value.warnings.join(" ").includes("model_not_found"));
    }
    assert.ok(!JSON.stringify(value).includes("SECRET"));
    assert.equal(attempts, 1);
  });
}

test("thrown transport error is not returned as successful partial output", async () => {
  const factory: ClientFactory = () => ({
    responses: {
      async create() {
        return (async function* () {
          yield item(call()) as never;
          throw new Error("SECRET");
        })();
      },
    },
  });
  const value = await createCodexProvider(factory).search({
    query: "x",
    model: undefined,
    registry: registry(),
    signal: new AbortController().signal,
    onProgress: undefined,
  });
  assert.equal(value.status, "error");
  assert.ok(!JSON.stringify(value).includes("SECRET"));
});

test("verified default, explicit selection and URL normalization", () => {
  assert.equal(
    resolveModel(registry(["other", "gpt-5.6-sol", "gpt-6.1-sol"])).id,
    "gpt-6.1-sol",
  );
  assert.equal(resolveModel(registry()).id, "gpt-6.1-sol");
  assert.throws(() => resolveModel(registry(["other"])), /No matching/);
  assert.equal(
    resolveModel(registry(["other", "gpt-6.1-sol"]), "other").id,
    "other",
  );
  assert.throws(
    () => resolveModel(registry(), "missing"),
    /providers.openai-codex.model/,
  );
  assert.throws(() => resolveModel(registry([])), /No matching/);
  for (const suffix of ["", "/", "/codex", "/codex/responses/"])
    assert.equal(
      codexBaseUrl(`https://example.org${suffix}`),
      "https://example.org/codex",
    );
  for (const bad of [
    "file:///secret",
    "javascript:alert(1)",
    "https://a:b@example.org",
    "https://example.org\nspoof",
  ])
    assert.equal(webUrl(bad), false);
});

test("invalid native URLs/offsets are not promoted to citations", async () => {
  const { result } = run([
    done([
      call(),
      message("text", [
        {
          type: "url_citation",
          url: "file:///secret",
          start_index: 0,
          end_index: 4,
        },
        {
          type: "url_citation",
          url: "https://example.org",
          start_index: 0,
          end_index: 9999,
        },
      ]),
    ]),
  ]);
  const value = await result;
  assert.deepEqual(value.findings[0]?.citations, []);
  assert.match(value.warnings.join(" "), /invalid text offsets/);
});
