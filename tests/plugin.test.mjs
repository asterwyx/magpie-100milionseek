import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import createPlugin, { normalizeSystemOne } from "../index.mjs";

const providerId = "100milionseek";
const baseURL = "https://100milionseek.top/v1";
const catalogURL = "https://models.opencode.ai/catalog.json";
const modelId = "deepseek-v4.1-flash-free";
const judgeId = "jev-1.13-free";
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
  assert.equal(login.prompts.length, 1);
  assert.equal(login.prompts[0].type, "password");
  assert.equal(typeof login.prompts[0].validate(" "), "string");
  const [signedIn, models, quota] = await Promise.all([
    login.authorize({ apiKey: ` ${account.key} ` }),
    plugin.provider.models({ models: {} }, { auth: account }),
    plugin.auth.usage(async () => account),
  ]);
  assert.deepEqual(signedIn, { type: "success", key: account.key });
  assert.deepEqual(Object.keys(models), [modelId, judgeId]);
  assert.equal(models[modelId].name, "DeepSeek");
  assert.deepEqual(models[modelId].limit, { context: 190_000, output: 65_536 });
  assert.deepEqual(models[modelId].api, { id: modelId, url: baseURL, npm: "@ai-sdk/openai-compatible" });
  assert.deepEqual(models[modelId].capabilities, {
    input: { text: true, image: true, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
    reasoning: true,
    temperature: true,
  });
  assert.equal(models[modelId].capabilities.toolcall, undefined);
  assert.equal(models[modelId].capabilities.attachment, undefined);
  assert.equal(models[modelId].free, undefined);
  assert.equal(config.provider[providerId].decide, true);
  assert.equal(models[judgeId].decides, true);
  assert.equal(models[judgeId].free, undefined);
  assert.deepEqual(models[judgeId].api, {
    id: judgeId,
    url: baseURL,
    npm: "@ai-sdk/openai-compatible",
  });
  assert.deepEqual(models[modelId].variants, {
    low: { reasoningEffort: "low" },
    high: { reasoningEffort: "high" },
    max: { reasoningEffort: "max" },
  });
  assert.equal(models[modelId].temperature, true);
  assert.deepEqual(models[modelId].cost, { input: 0, output: 0, cache: { read: 0, write: 0 } });
  assert.deepEqual(quota.windows, [{ name: "Daily quota", used: 25, amount: 25, limit: 100, unit: "tokens", resetsAt: reset }]);
  const loader = await plugin.auth.loader(async () => account);
  assert.equal(loader.apiKey, account.key);
  assert.equal(loader.baseURL, baseURL);
  assert.equal(typeof loader.fetch, "function");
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
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    }
    return Promise.resolve(Response.json({ data: [{ id: modelId, context_length: 198_000 }] }));
  });

  const plugin = await createPlugin({ catalogTimeout: 20 });
  const keepAlive = setTimeout(() => {}, 100);
  const models = await plugin.provider.models({}, { auth: account }).finally(() => clearTimeout(keepAlive));
  assert.deepEqual(models[modelId].capabilities, {
    input: { text: true },
    output: { text: true },
    reasoning: true,
  });
  assert.equal(models[modelId].variants, undefined);
  assert.deepEqual(models[modelId].limit, { context: 198_000, output: 64_000 });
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
  assert.deepEqual(Object.keys(await plugin.provider.models({}, { auth: account })), [judgeId]);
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

test("a Cloudflare 403 is an ordinary error, not a sign-in expiry", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    return new Response("<html>blocked by Cloudflare</html>", {
      status: 403,
      headers: { "content-type": "text/html" },
    });
  });
  const plugin = await createPlugin();
  const usage = await plugin.auth.usage(async () => account);
  assert.equal(usage.signIn, "kept");
  assert.match(usage.error, /HTTP 403/);
  await assert.rejects(plugin.provider.models({}, { auth: account }), (error) => {
    assert.match(error.message, /HTTP 403/);
    assert.equal(error.signIn, undefined);
    return true;
  });
});

test("vendor key error codes expire the sign-in outside 401", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json(catalog);
    return Response.json({ error: { code: "invalid_api_key", message: "The key is wrong." } }, { status: 400 });
  });
  const plugin = await createPlugin();
  assert.equal((await plugin.auth.usage(async () => account)).signIn, "expired");
  await assert.rejects(plugin.provider.models({}, { auth: account }), { signIn: "expired" });
});

test("string context and output limits are kept as live limits", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === catalogURL) return Response.json({ models: {}, providers: {} });
    return Response.json({
      data: [
        { id: modelId, context_length: " 190000 ", max_output_tokens: "65536" },
        { id: "future-model", context_length: "not-a-number" },
      ],
    });
  });
  const plugin = await createPlugin();
  const models = await plugin.provider.models({}, { auth: account });
  assert.deepEqual(models[modelId].limit, { context: 190_000, output: 65_536 });
  assert.equal(models["future-model"].limit.context, 0);
});

test("the System One judge is listed and its probabilities become Magpie answers", async (context) => {
  let request;
  context.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url) === catalogURL) return Response.json({ models: {}, providers: {} });
    if (String(url) === `${baseURL}/models`) return Response.json({ data: [] });
    assert.equal(String(url), `${baseURL}/systemone`);
    request = JSON.parse(options.body);
    return Response.json({ answers: { intent: 0.91, effort: { probability: "0.2" } } });
  });

  const plugin = await createPlugin();
  const models = await plugin.provider.models({}, { auth: account });
  assert.equal(models[judgeId].decides, true);
  assert.equal(models[judgeId].free, undefined);

  const loader = await plugin.auth.loader(async () => account);
  const response = await loader.fetch(`${baseURL}/systemone`, {
    method: "POST",
    headers: { authorization: `Bearer ${account.key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: judgeId,
      state: { message: "hello" },
      questions: { intent: { type: "choice" }, effort: { type: "noul" } },
    }),
  });
  const body = await response.json();
  assert.deepEqual(body.answers, { intent: { score: 0.91 }, effort: { score: 0.2 } });
  assert.equal(request.model, judgeId);
  assert.deepEqual(request.questions, { intent: { type: "choice" }, effort: { type: "noul" } });
});

test("System One normalization leaves Magpie-shaped answers and bare lists readable", () => {
  const shaped = {
    model: judgeId,
    answers: { intent: { choice: "coding", confidence: 0.9 } },
  };
  assert.deepEqual(normalizeSystemOne(shaped, {}), shaped);
  assert.deepEqual(normalizeSystemOne({ answers: [0.2, 0.9] }, ["a", "b"]).answers, {
    a: { score: 0.2 },
    b: { score: 0.9 },
  });
  assert.deepEqual(normalizeSystemOne({ error: { message: "nope" } }, {}), { error: { message: "nope" } });
});

test("non-System One requests pass through the loader fetch untouched", async (context) => {
  const payload = { choices: [{ message: { content: "hello" } }] };
  context.mock.method(globalThis, "fetch", async () => Response.json(payload));
  const plugin = await createPlugin();
  const loader = await plugin.auth.loader(async () => account);
  const response = await loader.fetch(`${baseURL}/chat/completions`, { method: "POST", body: "{}" });
  assert.deepEqual(await response.json(), payload);
});

test("the plugin metadata embeds the bundled favicon", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const favicon = await readFile(new URL("../icon.svg", import.meta.url), "utf8");
  assert.equal(manifest.name, providerId);
  assert.equal(manifest.magpie.name, providerId);
  assert.equal(manifest.magpie.icon, `data:image/svg+xml;base64,${Buffer.from(favicon.trimEnd()).toString("base64")}`);
});
