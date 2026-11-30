import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import createPlugin from "../index.mjs";

const providerId = "100milionseek";
const baseURL = "https://100milionseek.top/v1";
const modelId = "deepseek-v4.1-flash-free";
const account = { type: "api", key: "hms-mock-key" };
const reset = new Date(Date.now() + 60_000).toISOString();

test("one authenticated models request supplies login, models, and quota", async (context) => {
  const transport = context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, `${baseURL}/models`);
    assert.equal(options.headers.authorization, `Bearer ${account.key}`);
    return Response.json({ data: [{ id: modelId, name: "DeepSeek", context_length: 190_000 }] }, {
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
  assert.deepEqual(Object.keys(models), [modelId]);
  assert.equal(models[modelId].name, "DeepSeek");
  assert.deepEqual(models[modelId].limit, { context: 190_000, output: 64_000 });
  assert.deepEqual(models[modelId].api, { id: modelId, url: baseURL, npm: "@ai-sdk/openai-compatible" });
  assert.deepEqual(models[modelId].capabilities, {
    input: { text: true },
    output: { text: true },
    toolcall: true,
    reasoning: true,
  });
  assert.equal(models[modelId].variants, undefined);
  assert.deepEqual(quota.windows, [{ name: "Daily quota", used: 25, amount: 25, limit: 100, unit: "tokens", resetsAt: reset }]);
  assert.deepEqual(await plugin.auth.loader(async () => account), { apiKey: account.key, baseURL });
  assert.equal(transport.mock.callCount(), 1);
  assert.equal(plugin.auth.checkin, undefined);
});

test("quota stays account-scoped and a rejected key does not become a saved sign-in", async (context) => {
  context.mock.method(globalThis, "fetch", async (_url, { headers }) => {
    if (headers.authorization !== `Bearer ${account.key}`) return new Response(null, { status: 401 });
    return Response.json({ data: [] });
  });
  const plugin = await createPlugin();
  assert.deepEqual(await plugin.provider.models({}, { auth: account }), {});
  assert.deepEqual((await plugin.auth.usage(async () => account)).windows, [{ name: "Daily quota", display: "—" }]);

  const rejected = { key: "hms-invalid" };
  assert.equal((await plugin.auth.methods[0].authorize({ apiKey: rejected.key })).type, "failed");
  assert.equal((await plugin.auth.usage(async () => rejected)).signIn, "expired");
  await assert.rejects(plugin.provider.models({}, { auth: rejected }), { signIn: "expired" });
});

test("an exhausted quota stays readable even if the service rejects the model listing", async (context) => {
  context.mock.method(globalThis, "fetch", async () => Response.json({ error: { code: "daily_quota_exceeded" } }, {
    status: 429,
    headers: { "x-quota-limit": "100", "x-quota-used": "101", "x-quota-remaining": "0", "x-quota-reset": reset },
  }));
  const plugin = await createPlugin();
  const { windows } = await plugin.auth.usage(async () => account);
  assert.equal(windows[0].used, 100);
  assert.equal(windows[0].amount, 101);
  assert.equal(windows[0].resetsAt, reset);
  await assert.rejects(plugin.provider.models({}, { auth: account }), /daily quota is exhausted/);
});

test("the plugin metadata embeds the bundled favicon", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const favicon = await readFile(new URL("../icon.svg", import.meta.url), "utf8");
  assert.equal(manifest.name, providerId);
  assert.equal(manifest.magpie.name, providerId);
  assert.equal(manifest.magpie.icon, `data:image/svg+xml;base64,${Buffer.from(favicon.trimEnd()).toString("base64")}`);
});
