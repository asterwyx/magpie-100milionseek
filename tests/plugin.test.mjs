import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import createPlugin from "../index.mjs";

const providerId = "100milionseek";
const baseURL = "https://100milionseek.top/v1";
const catalogURL = "https://models.opencode.ai/catalog.json";
const modelId = "deepseek-v4.1-flash-free";
const decisionModelId = "jev-latest";
const account = { type: "api", key: "test-api-key" };
const reset = new Date(Date.now() + 60_000).toISOString();
const catalog = {
  models: {},
  providers: {
    opencode: {
      models: {
        [modelId]: {
          id: modelId,
          name: "DeepSeek V4.1 Flash Free",
          attachment: true,
          reasoning: true,
          reasoning_options: [
            { type: "toggle" },
            { type: "effort", values: ["low", "high", "max"] },
          ],
          tool_call: true,
          temperature: true,
          modalities: { input: ["text", "image"], output: ["text"] },
          limit: { context: 200_000, output: 32_000 },
        },
      },
    },
  },
};

test("one authenticated models request supplies login, models, quota, and catalog capabilities", async (context) => {
  const requested = [];
  const transport = context.mock.method(globalThis, "fetch", async (url, options) => {
    requested.push({ url: String(url), headers: new Headers(options.headers) });
    if (String(url) === catalogURL) return Response.json(catalog);
    assert.equal(String(url), `${baseURL}/models`);
    assert.equal(options.headers.authorization, `Bearer ${account.key}`);
    return Response.json({
      data: [{ id: modelId, name: "DeepSeek", context_length: 190_000, max_output_tokens: 65_536 }],
    }, {
      headers: { "x-quota-limit": "100", "x-quota-remaining": "75", "x-quota-reset": reset },
    });
  });

  const plugin = await createPlugin();
  const config = {};
  plugin.config(config);
  assert.equal(config.provider[providerId].name, providerId);
  assert.equal(config.provider[providerId].api, baseURL);
  assert.equal(plugin.auth.provider, providerId);
  const [login] = plugin.auth.methods;
  assert.equal(login.label, "API Key");
  assert.equal(login.labels.zh, "API 密钥");
  assert.equal(login.prompts.length, 1);
  assert.equal(login.prompts[0].type, "password");
  assert.equal(login.prompts[0].messages.zh, "100milionseek API 密钥");
  assert.equal(typeof login.prompts[0].validate(" "), "string");
  const [signedIn, models, quota] = await Promise.all([
    login.authorize({ apiKey: ` ${account.key} ` }),
    plugin.provider.models({ models: {} }, { auth: account }),
    plugin.auth.usage(async () => account),
  ]);
  assert.deepEqual(signedIn, { type: "success", key: account.key });
  assert.deepEqual(Object.keys(models), [modelId, decisionModelId]);
  assert.equal(models[modelId].name, "DeepSeek");
  assert.deepEqual(models[modelId].limit, { context: 190_000, output: 65_536 });
  assert.deepEqual(models[modelId].api, { id: modelId, url: baseURL, npm: "@ai-sdk/openai-compatible" });
  assert.deepEqual(models[modelId].capabilities, {
    input: { text: true, image: true, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
    reasoning: true,
    temperature: true,
  });
  assert.deepEqual(models[modelId].variants, {
    low: { reasoningEffort: "low" },
    high: { reasoningEffort: "high" },
    max: { reasoningEffort: "max" },
  });
  assert.equal(models[modelId].temperature, true);
  assert.deepEqual(models[modelId].cost, { input: 0, output: 0, cache: { read: 0, write: 0 } });
  assert.deepEqual(quota.windows, [{ name: "Daily quota", used: 25, amount: 25, limit: 100, unit: "tokens", resetsAt: reset }]);
  assert.deepEqual(await plugin.auth.loader(async () => account), { apiKey: account.key, baseURL });
  assert.equal(transport.mock.callCount(), 2);
  assert.equal(requested.filter(({ url }) => url === catalogURL).length, 1);
  assert.equal(plugin.auth.checkin, undefined);
});

test("catalog failures keep the documented model capabilities", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return new Response(null, { status: 503 });
    return Response.json({ data: [{ id: modelId, context_length: 198_000 }] });
  });

  const plugin = await createPlugin();
  const models = await plugin.provider.models({}, { auth: account });
  assert.deepEqual(models[modelId].capabilities, {
    input: { text: true },
    output: { text: true },
    reasoning: true,
  });
  assert.equal(models[modelId].variants, undefined);
  assert.deepEqual(models[modelId].limit, { context: 198_000, output: 64_000 });
});

test("a hanging catalog is abandoned at the catalog timeout", async (context) => {
  context.mock.method(globalThis, "fetch", (url, options) => {
    if (String(url) === catalogURL) {
      return new Promise((_, reject) => {
        if (options.signal.aborted) return reject(options.signal.reason);
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    }
    return Promise.resolve(Response.json({ data: [{ id: modelId, context_length: 198_000 }] }));
  });

  // AbortSignal.timeout is unref'd; keep the test's event loop alive until it fires.
  const keepAlive = setTimeout(() => {}, 1_000);
  try {
    const plugin = await createPlugin({ catalogTimeout: 20 });
    const models = await plugin.provider.models({}, { auth: account });
    assert.deepEqual(models[modelId].capabilities, {
      input: { text: true },
      output: { text: true },
      reasoning: true,
    });
    assert.equal(models[modelId].variants, undefined);
    assert.deepEqual(models[modelId].limit, { context: 198_000, output: 64_000 });
  } finally {
    clearTimeout(keepAlive);
  }
});

test("each model refresh reads the catalog again", async (context) => {
  let catalogCalls = 0;
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) {
      catalogCalls += 1;
      return Response.json(catalog);
    }
    return Response.json({ data: [{ id: modelId, context_length: 190_000, max_output_tokens: 65_536 }] });
  });

  const plugin = await createPlugin();
  await plugin.provider.models({}, { auth: account });
  await plugin.provider.models({}, { auth: account });
  assert.equal(catalogCalls, 2);
});

test("models absent from the catalog keep only live limits", async (context) => {
  const future = "future-model";
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    return Response.json({ data: [{ id: future, context_length: 8_192, max_output_tokens: 2_048 }] });
  });

  const plugin = await createPlugin();
  const models = await plugin.provider.models({}, { auth: account });
  assert.deepEqual(models[future].capabilities, {
    input: { text: true },
    output: { text: true },
  });
  assert.equal(models[future].variants, undefined);
  assert.deepEqual(models[future].limit, { context: 8_192, output: 2_048 });
  assert.equal(models[future].cost, undefined);
});

test("quota stays account-scoped and a rejected key does not become a saved sign-in", async (context) => {
  context.mock.method(globalThis, "fetch", async (url, { headers }) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    if (headers.authorization !== `Bearer ${account.key}`) return new Response(null, { status: 401 });
    return Response.json({ data: [] });
  });
  const plugin = await createPlugin();
  assert.deepEqual(await plugin.provider.models({}, { auth: account }), {});
  assert.deepEqual((await plugin.auth.usage(async () => account)).windows, [{ name: "Daily quota", display: "—" }]);

  const rejected = { key: "test-invalid-key" };
  assert.equal((await plugin.auth.methods[0].authorize({ apiKey: rejected.key })).type, "failed");
  assert.equal((await plugin.auth.usage(async () => rejected)).signIn, "expired");
  await assert.rejects(plugin.provider.models({}, { auth: rejected }), { signIn: "expired" });
});

test("an exhausted quota stays readable even if the service rejects the model listing", async (context) => {
  const resetAt = "2026-11-13T00:00:00.000Z";
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    return Response.json({
      error: {
        message: "You have exceeded your daily allowance.",
        type: "rate_limit_error",
        code: "daily_quota_exceeded",
        limit: 100_000_000,
        used: 100_000_412,
        reset_at: resetAt,
        retry_after_s: 30_512,
      },
    }, {
      status: 429,
      headers: { "x-quota-remaining": "0", "retry-after": "30512" },
    });
  });
  const plugin = await createPlugin();
  const { windows, error } = await plugin.auth.usage(async () => account);
  assert.equal(error, undefined);
  assert.deepEqual(windows, [{
    name: "Daily quota",
    limit: 100_000_000,
    unit: "tokens",
    amount: 100_000_412,
    used: 100,
    resetsAt: resetAt,
  }]);
  await assert.rejects(plugin.provider.models({}, { auth: account }), /daily quota is exhausted/);
});

test("a 403 is an ordinary failure, not an expired sign-in", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    return new Response("<html>Just a moment...</html>", {
      status: 403,
      headers: { "content-type": "text/html" },
    });
  });

  const plugin = await createPlugin();
  const { error, signIn } = await plugin.auth.usage(async () => account);
  assert.match(error, /HTTP 403/);
  assert.equal(signIn, "kept");
  await assert.rejects(plugin.provider.models({}, { auth: account }), (failure) => {
    assert.equal(failure.signIn, undefined);
    assert.match(failure.message, /HTTP 403/);
    return true;
  });
});

test("the vendor's API key error codes mark the sign-in expired", async (context) => {
  const codes = {
    "key-invalid": "invalid_api_key",
    "key-missing": "missing_api_key",
  };
  context.mock.method(globalThis, "fetch", async (url, { headers }) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    const code = codes[headers.authorization.slice("Bearer ".length)];
    return Response.json({ error: { code } }, { status: 403 });
  });

  const plugin = await createPlugin();
  for (const [key, code] of Object.entries(codes)) {
    await assert.rejects(plugin.provider.models({}, { auth: { key } }), { signIn: "expired" }, code);
  }
});

test("string context_length and max_output_tokens are kept as numbers", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    return Response.json({
      data: [{ id: modelId, context_length: "205000", max_output_tokens: "40000" }],
    });
  });

  const plugin = await createPlugin();
  const models = await plugin.provider.models({}, { auth: account });
  assert.deepEqual(models[modelId].limit, { context: 205_000, output: 40_000 });
});

test("the free daily model still spends the daily allowance, so it is not marked free", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    return Response.json({ data: [{ id: modelId, context_length: 198_000 }] });
  });

  const plugin = await createPlugin();
  const models = await plugin.provider.models({}, { auth: account });
  // 100milionseek's docs define the 100M daily allowance as this model's tokens.
  assert.equal(models[modelId].free, undefined);
  assert.deepEqual(models[modelId].cost, { input: 0, output: 0, cache: { read: 0, write: 0 } });
});

test("the provider declares System One and lists a decision model aliasing the vendor model", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    return Response.json({ data: [{ id: modelId, context_length: 198_000 }] });
  });

  const plugin = await createPlugin();
  const config = {};
  plugin.config(config);
  assert.equal(config.provider[providerId].decide, true);

  const models = await plugin.provider.models({}, { auth: account });
  assert.equal(models[decisionModelId].decides, true);
  assert.equal(models[decisionModelId].api.id, modelId);
  assert.equal(models[decisionModelId].api.url, baseURL);
  assert.equal(models[modelId].decides, undefined);
});

test("the plugin metadata embeds the bundled favicon", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const favicon = await readFile(new URL("../icon.svg", import.meta.url), "utf8");
  assert.equal(manifest.name, providerId);
  assert.equal(manifest.magpie.name, providerId);
  assert.equal(manifest.magpie.icon, `data:image/svg+xml;base64,${Buffer.from(favicon.trimEnd()).toString("base64")}`);
});
