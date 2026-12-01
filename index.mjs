const ID = "100milionseek";
const BASE_URL = "https://100milionseek.top/v1";
const SDK = "@ai-sdk/openai-compatible";
const FREE_MODEL = "deepseek-v4.1-flash-free";
const CATALOG_URL = "https://models.opencode.ai/experimental/v2.0/api.json";
const CATALOG_TIMEOUT_MS = 4_000;
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const CATALOG_FAIL_TTL_MS = 10 * 60 * 1000;
const MODALITIES = ["text", "image", "audio", "video", "pdf"];
const PROVIDER_PRIORITY = [
  "deepseek",
  "zhipuai",
  "moonshotai",
  "minimax",
  "alibaba",
  "openai",
  "anthropic",
  "google",
  "opencode",
  "bfl",
  "black-forest-labs",
  "fal",
  "replicate",
];

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function quotaNumber(headers, name) {
  const value = headers.get(`x-quota-${name}`);
  if (!value?.trim()) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

function quotaWindow(headers) {
  const limit = quotaNumber(headers, "limit");
  const remaining = quotaNumber(headers, "remaining");
  const used = quotaNumber(headers, "used") ?? (
    limit !== undefined && remaining !== undefined ? Math.max(0, limit - remaining) : undefined
  );
  const reset = Date.parse(headers.get("x-quota-reset"));
  return {
    name: "Daily quota",
    ...(limit > 0 ? { limit, unit: "tokens" } : {}),
    ...(used !== undefined ? { amount: used } : {}),
    ...(limit > 0 && used !== undefined ? { used: Math.min(100, used / limit * 100) } : { display: "—" }),
    ...(Number.isFinite(reset) ? { resetsAt: new Date(reset).toISOString() } : {}),
  };
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function providerRank(provider) {
  const rank = PROVIDER_PRIORITY.indexOf(provider);
  return rank === -1 ? PROVIDER_PRIORITY.length : rank;
}

function buildCatalogIndex(payload) {
  const index = new Map();
  if (!payload || typeof payload !== "object") return index;

  for (const [provider, entry] of Object.entries(payload)) {
    if (!entry || typeof entry !== "object" || !entry.models || typeof entry.models !== "object") continue;
    for (const [id, model] of Object.entries(entry.models)) {
      const key = clean(id).toLowerCase();
      if (!key || !model || typeof model !== "object") continue;
      const previous = index.get(key);
      if (previous && providerRank(previous.provider) <= providerRank(provider)) continue;
      index.set(key, { provider, entry: model });
    }
  }
  return index;
}

function modalityFlags(modalities) {
  const list = Array.isArray(modalities) && modalities.length ? modalities : ["text"];
  return Object.fromEntries(MODALITIES.map((kind) => [
    kind,
    list.some((value) => typeof value === "string" && (value === kind || value.startsWith(`${kind}/`))),
  ]));
}

function variantsOf(reasoning) {
  if (!Array.isArray(reasoning?.effort)) return undefined;
  const variants = {};
  for (const value of reasoning.effort) {
    const level = clean(value);
    if (level && level !== "default") variants[level] = { reasoningEffort: level };
  }
  return Object.keys(variants).length ? variants : undefined;
}

function modelForHost(model, entry) {
  const id = clean(model.id);
  const documented = id === FREE_MODEL;
  const context = model.limit?.context ?? model.context_length;
  const output = model.limit?.output ?? model.max_output_tokens;
  const catalogContext = entry?.limit?.context;
  const catalogOutput = entry?.limit?.output;
  const reasoning = entry?.capabilities?.reasoning;
  const tools = entry?.capabilities?.tools?.supported;
  const temperature = entry?.capabilities?.temperature;
  const input = entry?.modalities?.input;
  const outputModalities = entry?.modalities?.output;
  const variants = variantsOf(reasoning);
  const capabilities = entry ? {
    input: modalityFlags(input),
    output: modalityFlags(outputModalities),
    toolcall: typeof tools === "boolean" ? tools : documented,
    reasoning: typeof reasoning?.supported === "boolean" ? reasoning.supported : documented,
    attachment: (Array.isArray(input) ? input : []).some((kind) => (
      typeof kind === "string" && kind !== "text" && !kind.startsWith("text/")
    )),
    ...(typeof temperature === "boolean" ? { temperature } : {}),
  } : {
    input: { text: true },
    output: { text: true },
    toolcall: documented,
    ...(documented ? { reasoning: true } : {}),
  };
  return {
    id,
    providerID: ID,
    name: clean(model.name) || clean(entry?.name) || id,
    api: { id, url: BASE_URL, npm: SDK },
    status: "active",
    capabilities,
    limit: {
      context: positiveInteger(context) ?? (documented ? 198_000 : positiveInteger(catalogContext) ?? 0),
      output: positiveInteger(output) ?? (documented ? 64_000 : positiveInteger(catalogOutput) ?? 0),
    },
    ...(documented ? { cost: { input: 0, output: 0, cache: { read: 0, write: 0 } } } : {}),
    ...(variants ? { variants } : {}),
    ...(typeof temperature === "boolean" ? { temperature } : {}),
  };
}

function createCatalogLoader() {
  let index = new Map();
  let fetchedAt = 0;
  let failedAt = 0;
  let pending;

  return function loadCatalog(signal) {
    signal?.throwIfAborted();
    const now = Date.now();
    if (fetchedAt && now - fetchedAt < CATALOG_TTL_MS) return Promise.resolve(index);
    if (failedAt && now - failedAt < CATALOG_FAIL_TTL_MS) return Promise.resolve(index);
    if (pending) return waitFor(pending, signal);

    pending = (async () => {
      try {
        const response = await fetch(CATALOG_URL, {
          headers: { accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`OpenCode model catalog returned HTTP ${response.status}`);
        const next = buildCatalogIndex(await response.json());
        if (!next.size) throw new Error("OpenCode model catalog is empty");
        index = next;
        fetchedAt = Date.now();
        failedAt = 0;
        return index;
      } catch {
        failedAt = Date.now();
        return index;
      } finally {
        pending = undefined;
      }
    })();
    return waitFor(pending, signal);
  };
}

async function fetchSnapshot(key) {
  const response = await fetch(`${BASE_URL}/models`, {
    headers: { authorization: `Bearer ${key}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error("100milionseek API Key is invalid or expired"), { signIn: "expired" });
  }
  const quota = quotaWindow(response.headers);
  if (!response.ok) {
    if (response.status === 429) {
      const body = await response.json().catch(() => null);
      if (body?.error?.code === "daily_quota_exceeded" && quota.used === 100) {
        return { models: null, quota };
      }
    }
    throw new Error(`100milionseek /models returned HTTP ${response.status}`);
  }
  const data = (await response.json())?.data;
  if (!Array.isArray(data) || data.some((model) => !clean(model?.id))) {
    throw new Error("100milionseek returned an invalid model list");
  }
  return { models: data, quota };
}

async function waitFor(pending, signal) {
  if (!signal) return pending;
  let abort;
  try {
    return await Promise.race([pending, new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    })]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export default async function HundredMillionSeekPlugin() {
  const snapshots = new Map();
  const loadCatalog = createCatalogLoader();

  async function readSnapshot(key, signal) {
    if (!key) throw Object.assign(new Error("Enter a 100milionseek API Key"), { signIn: "expired" });
    signal?.throwIfAborted();
    if (!snapshots.has(key)) {
      snapshots.set(key, fetchSnapshot(key).then((snapshot) => {
        const reset = Date.parse(snapshot.quota.resetsAt);
        const ttl = Number.isFinite(reset) ? Math.min(5_000, reset - Date.now()) : 5_000;
        if (ttl > 0) setTimeout(() => snapshots.delete(key), ttl).unref?.();
        else snapshots.delete(key);
        return snapshot;
      }, (error) => {
        snapshots.delete(key);
        throw error;
      }));
    }
    return waitFor(snapshots.get(key), signal);
  }

  return {
    config(cfg) {
      cfg.provider ??= {};
      cfg.provider[ID] = { ...cfg.provider[ID], name: ID, api: BASE_URL, npm: SDK };
    },
    auth: {
      provider: ID,
      maxConcurrency: 5,
      methods: [{
        type: "api",
        label: "API Key",
        prompts: [{
          type: "password",
          key: "apiKey",
          message: "100milionseek API Key",
          validate: (value) => clean(value) ? undefined : "Enter a 100milionseek API Key",
        }],
        async authorize(inputs, { signal } = {}) {
          const key = clean(inputs?.apiKey);
          try {
            await readSnapshot(key, signal);
            return { type: "success", key };
          } catch (error) {
            return { type: "failed", error: error.message };
          }
        },
      }],
      async loader(getAuth) {
        return { baseURL: BASE_URL, apiKey: clean((await getAuth())?.key) };
      },
      async usage(getAuth, _provider, { signal } = {}) {
        try {
          const { quota } = await readSnapshot(clean((await getAuth())?.key), signal);
          return { windows: [quota] };
        } catch (error) {
          return { error: error.message, signIn: error.signIn ?? "kept" };
        }
      },
    },
    provider: {
      id: ID,
      async models(provider, { auth, signal } = {}) {
        if (!auth) return provider.models;
        const [{ models }, catalog] = await Promise.all([
          readSnapshot(clean(auth.key), signal),
          loadCatalog(signal),
        ]);
        if (!models) throw new Error("100milionseek daily quota is exhausted");
        return Object.fromEntries(models.map((model) => {
          const id = clean(model.id);
          return [id, modelForHost(model, catalog.get(id.toLowerCase())?.entry)];
        }));
      },
    },
  };
}
