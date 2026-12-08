import { Models } from "@opencode-ai/models";

const ID = "100milionseek";
const BASE_URL = "https://100milionseek.top/v1";
const SDK = "@ai-sdk/openai-compatible";
const FREE_MODEL = "deepseek-v4.1-flash-free";
const JUDGE_MODEL = "jev-1.13-free";
const MODELS_DEV_BASE_URL = "https://models.opencode.ai";
const CATALOG_TIMEOUT_MS = 5_000;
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
  "xai",
  "mistral",
  "opencode",
  "bfl",
  "black-forest-labs",
  "fal",
  "replicate",
];
const catalogClient = Models.make({ baseUrl: MODELS_DEV_BASE_URL });

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function quotaNumber(headers, name) {
  const value = headers.get(`x-quota-${name}`);
  if (!value?.trim()) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

function quotaCount(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function quotaWindow(headers, error) {
  const limit = quotaNumber(headers, "limit") ?? quotaCount(error?.limit);
  const remaining = quotaNumber(headers, "remaining");
  const used = quotaNumber(headers, "used") ?? quotaCount(error?.used) ?? (
    limit !== undefined && remaining !== undefined ? Math.max(0, limit - remaining) : undefined
  );
  const reset = Date.parse(headers.get("x-quota-reset"));
  const bodyReset = Date.parse(error?.reset_at);
  const retryAfter = quotaCount(error?.retry_after_s);
  const resetsAt = Number.isFinite(reset) ? reset
    : Number.isFinite(bodyReset) ? bodyReset
    : retryAfter !== undefined ? Date.now() + retryAfter * 1000
    : undefined;
  return {
    name: "Daily quota",
    ...(limit > 0 ? { limit, unit: "tokens" } : {}),
    ...(used !== undefined ? { amount: used } : {}),
    ...(limit > 0 && used !== undefined ? { used: Math.min(100, used / limit * 100) } : { display: "—" }),
    ...(resetsAt !== undefined ? { resetsAt: new Date(resetsAt).toISOString() } : {}),
  };
}

function positiveInteger(value) {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function providerRank(provider) {
  const rank = PROVIDER_PRIORITY.indexOf(provider);
  return rank === -1 ? PROVIDER_PRIORITY.length : rank;
}

function modelFields(entry, reasoningOptions) {
  if (!entry || typeof entry !== "object") return null;
  const fields = { ...entry };
  delete fields.id;
  return {
    ...fields,
    ...(Array.isArray(reasoningOptions) && reasoningOptions.length
      ? { reasoning_options: reasoningOptions }
      : {}),
  };
}

function buildModelCatalog(models, providers) {
  const catalog = new Map();
  const ranks = new Map();

  if (models && typeof models === "object") {
    for (const [key, entry] of Object.entries(models)) {
      if (!entry || typeof entry !== "object") continue;
      const slash = key.indexOf("/");
      if (slash < 1) continue;
      const provider = key.slice(0, slash);
      const id = key.slice(slash + 1);
      if (!id) continue;
      const modelID = id.toLowerCase();
      const rank = providerRank(provider);
      const previousRank = ranks.get(modelID);
      if (previousRank !== undefined && previousRank <= rank) continue;
      const fields = modelFields(entry, providers?.[provider]?.models?.[id]?.reasoning_options);
      if (!fields) continue;
      ranks.set(modelID, rank);
      catalog.set(modelID, fields);
    }
  }

  // Provider-specific entries fill in models the provider-agnostic map omits,
  // such as OpenCode's own free models.
  if (providers && typeof providers === "object") {
    for (const [provider, info] of Object.entries(providers)) {
      const providerModels = info?.models;
      if (!providerModels || typeof providerModels !== "object") continue;
      for (const [id, entry] of Object.entries(providerModels)) {
        const modelID = id.toLowerCase();
        if (!modelID) continue;
        const rank = providerRank(provider);
        const previousRank = ranks.get(modelID);
        const existing = catalog.get(modelID);
        if (existing && previousRank !== undefined && previousRank < rank) continue;
        if (existing && previousRank === rank) {
          if (!existing.reasoning_options
            && Array.isArray(entry?.reasoning_options)
            && entry.reasoning_options.length) {
            catalog.set(modelID, { ...existing, reasoning_options: entry.reasoning_options });
          }
          continue;
        }
        const fields = modelFields(entry, entry?.reasoning_options);
        if (!fields) continue;
        ranks.set(modelID, rank);
        catalog.set(modelID, fields);
      }
    }
  }

  return catalog;
}

function modalityFlags(values) {
  if (!Array.isArray(values)) return undefined;
  return Object.fromEntries(MODALITIES.map((kind) => [
    kind,
    values.some((value) => typeof value === "string" && (value === kind || value.startsWith(`${kind}/`))),
  ]));
}

function capabilityFlags(entry) {
  const modalities = entry?.modalities && typeof entry.modalities === "object" ? entry.modalities : {};
  const input = modalityFlags(modalities.input);
  const output = modalityFlags(modalities.output);
  const reasoning = typeof entry?.reasoning === "boolean" ? entry.reasoning : undefined;
  const temperature = typeof entry?.temperature === "boolean" ? entry.temperature : undefined;
  return {
    ...(input ? { input } : {}),
    ...(output ? { output } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
  };
}

function variantsFromReasoning(meta) {
  const options = Array.isArray(meta?.reasoning_options) ? meta.reasoning_options : [];
  const effort = options.find((option) => option?.type === "effort" && Array.isArray(option.values))?.values;
  if (!effort?.length) return undefined;
  const variants = {};
  for (const value of effort) {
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
  const variants = variantsFromReasoning(entry);
  const capabilities = entry ? capabilityFlags(entry) : {
    input: { text: true },
    output: { text: true },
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
    ...(typeof entry?.temperature === "boolean" ? { temperature: entry.temperature } : {}),
  };
}

function judgeModel() {
  return {
    id: JUDGE_MODEL,
    providerID: ID,
    name: "JEV 1.13 judge",
    api: { id: JUDGE_MODEL, url: BASE_URL, npm: SDK },
    status: "active",
    capabilities: { input: { text: true }, output: { text: true } },
    limit: { context: 0, output: 0 },
    decides: true,
  };
}

function probabilityOf(value) {
  const number = typeof value === "number" ? value
    : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
}

function answerOf(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.score !== undefined || value.confidence !== undefined || value.choice !== undefined) return value;
  const probability = probabilityOf(value.probability ?? value.p ?? value.value);
  return probability === null ? null : { score: probability };
}

function questionNames(questions) {
  if (Array.isArray(questions)) {
    return questions
      .map((question) => question?.key ?? question?.name ?? question?.id ?? question)
      .filter((question) => typeof question === "string" && question);
  }
  if (questions && typeof questions === "object") return Object.keys(questions);
  return [];
}

export function normalizeSystemOne(body, questions) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const source = body.answers ?? body.probabilities ?? body.scores ?? body.results;
  if (source === undefined || source === null) return body;

  const answers = {};
  let renamed = false;
  if (Array.isArray(source)) {
    const named = questionNames(questions);
    for (const [index, row] of source.entries()) {
      const question = row && typeof row === "object" && !Array.isArray(row)
        ? row.question ?? row.id ?? row.name
        : named[index];
      const probability = row && typeof row === "object" && !Array.isArray(row)
        ? probabilityOf(row.probability ?? row.p ?? row.score ?? row.value)
        : probabilityOf(row);
      if (question !== undefined && probability !== null) {
        answers[String(question)] = { score: probability };
        renamed = true;
      }
    }
  } else if (typeof source === "object") {
    for (const [question, value] of Object.entries(source)) {
      const answer = answerOf(value);
      if (answer) {
        answers[question] = answer;
        if (answer !== value) renamed = true;
        continue;
      }
      const probability = probabilityOf(value);
      if (probability !== null) {
        answers[question] = { score: probability };
        renamed = true;
      }
    }
  }
  return renamed ? { ...body, answers } : body;
}

function judgeFetch() {
  return async function fetchJudge(input, init) {
    const url = String(input instanceof Request ? input.url : input);
    const judge = new URL(url).pathname.endsWith("/systemone");
    let asked;
    if (judge && typeof init?.body === "string") {
      try {
        asked = JSON.parse(init.body)?.questions;
      } catch {
        // Not JSON: the vendor's own refusal is the answer.
      }
    }
    const response = await fetch(input, init);
    if (!judge) return response;
    const text = await response.text();
    let answered = text;
    try {
      const parsed = JSON.parse(text);
      answered = JSON.stringify(normalizeSystemOne(parsed, parsed?.questions ?? asked));
    } catch {
      // Non-JSON: hand the vendor's body back untouched.
    }
    const headers = new Headers(response.headers);
    for (const name of ["content-length", "content-encoding", "transfer-encoding"]) headers.delete(name);
    return new Response(answered, { status: response.status, statusText: response.statusText, headers });
  };
}

async function catalogOf(signal, timeout) {
  const deadline = AbortSignal.timeout(timeout);
  try {
    const payload = await catalogClient.catalog({ signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    return buildModelCatalog(payload?.models, payload?.providers);
  } catch {
    return new Map();
  }
}

async function fetchSnapshot(key) {
  const response = await fetch(`${BASE_URL}/models`, {
    headers: { authorization: `Bearer ${key}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401) {
    throw Object.assign(new Error("100milionseek API Key is invalid or expired"), { signIn: "expired" });
  }
  const quota = quotaWindow(response.headers);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const code = clean(body?.error?.code);
    if (code === "invalid_api_key" || code === "missing_api_key") {
      throw Object.assign(new Error("100milionseek API Key is invalid or expired"), { signIn: "expired" });
    }
    if (response.status === 429 && code === "daily_quota_exceeded") {
      return { models: null, quota: quotaWindow(response.headers, body.error) };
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

export default async function HundredMillionSeekPlugin({ catalogTimeout = CATALOG_TIMEOUT_MS } = {}) {
  const snapshots = new Map();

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
      cfg.provider[ID] = { ...cfg.provider[ID], name: ID, api: BASE_URL, npm: SDK, decide: true };
    },
    auth: {
      provider: ID,
      maxConcurrency: 5,
      methods: [{
        type: "api",
        label: "API Key",
        labels: {
          zh: "API 密钥",
          "zh-TW": "API 金鑰",
          ja: "API キー",
          de: "API-Schlüssel",
        },
        placeholder: "hms-…",
        prompts: [{
          type: "password",
          key: "apiKey",
          message: "100milionseek API Key",
          messages: {
            zh: "100milionseek API 密钥",
            "zh-TW": "100milionseek API 金鑰",
            ja: "100milionseek API キー",
            de: "100milionseek API-Schlüssel",
          },
          placeholder: "hms-…",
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
        return { baseURL: BASE_URL, apiKey: clean((await getAuth())?.key), fetch: judgeFetch() };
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
          catalogOf(signal, catalogTimeout),
        ]);
        if (!models) throw new Error("100milionseek daily quota is exhausted");
        const entries = Object.fromEntries(models.map((model) => {
          const id = clean(model.id);
          return [id, modelForHost(model, catalog.get(id.toLowerCase()))];
        }));
        entries[JUDGE_MODEL] = entries[JUDGE_MODEL]
          ? { ...entries[JUDGE_MODEL], decides: true }
          : judgeModel();
        return entries;
      },
    },
  };
}
