# 100milionseek

[100milionseek](https://100milionseek.top/docs) 的 Magpie Router 供应商插件。

```sh
magpie plugin add ./magpie-100milionseek
```

在 Magpie 的 Providers 中选择 `100milionseek`，输入 API Key。插件通过 `GET /v1/models` 验证 Key、读取模型列表，并从同一响应的 `x-quota-*` 头读取每日 Token 额度和重置时间。额度于 UTC 00:00 重置，无需签到；额度耗尽时（429 `daily_quota_exceeded`），`limit` / `used` / `reset_at` 从响应体读取。

登录判定只认厂商定义的 `401` 与 `missing_api_key` / `invalid_api_key`。Cloudflare 的 `403` 按普通 HTTP 错误处理，不会把账号标记成“需要重新登录”。

## 模型能力

Magpie 的 `rowOf` 只读 `capabilities.reasoning`、`capabilities.input` / `output`、`temperature`，以及模型级的 `cost` / `free` / `variants`。它不读 OpenCode 的 `capabilities.toolcall` / `attachment`，因此插件不输出这两个字段；所有列出的聊天模型在 Magpie 里都可以使用工具。目录里的图片输入、温度，以及 `deepseek-v4.1-flash-free` 的 `low` / `high` / `max` 三档思考等级仍会写入 Magpie 的模型结构。

模型能力与思考等级通过 `@opencode-ai/models` 从 models.dev 目录（`https://models.opencode.ai`）读取。插件不缓存目录数据，刷新频率由 Magpie 缓存模型列表的节奏控制。目录暂不可用时，插件仍按 `GET /v1/models` 返回上下文与输出上限；字符串形式的 `context_length` / `max_output_tokens` 也会被接受，不会静默回落到内置值。

`deepseek-v4.1-flash-free` 是每日 100M Token 额度本身：厂商文档说明额度按 `prompt_tokens + completion_tokens` 计，这个免费模型并不豁免，所以插件不设 `free: true`，额度卡片会照常显示它的消耗。

Magpie 的 `provider.models` hook 返回的模型表会整体替换该 provider 的模型表（宿主 `internal/plugin/host.js` 里 `given` 之后的 `out.models`）。因此插件无法保留用户在同一个 provider 下手工添加、但厂商列表里没有的模型；按模型 id 发出的请求仍可路由。

## System One

插件在 `config` hook 设置 `decide: true`，并在模型列表里提供 `jev-latest`，其 `api.id` 指向厂商唯一的 `deepseek-v4.1-flash-free`。Magpie 会把 `POST /v1/systemone`（`{model, state, questions}`）通过插件的 fetch 发到 `{baseURL}/systemone`；厂商按每个问题返回概率，每个 token 按 0.2 计入每日额度。`jev-latest` 只作路由组的分类器，不会出现在 Agent 的聊天模型里。

## 发版

版本记录文件为 `release.json`、`package.json` 和 `CHANGELOG.md`。修改 `release.json` 并合并到 `main` 会触发 `.github/workflows/release.yml`：CI 先跑 `npm test`，检查发版提交同时覆盖三个版本文件，再创建 `v<version>` tag、GitHub release，并发布 npm。发布需要 `NPM_TOKEN` repository secret；PR 阶段只跑检查，不会实际发版。

本地测试：`npm test`。
