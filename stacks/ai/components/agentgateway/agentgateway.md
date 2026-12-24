# Agentgateway

|               |                                                                                        |
| ------------- | -------------------------------------------------------------------------------------- |
| Homepage      | https://agentgateway.dev/                                                              |
| Source code   | https://github.com/agentgateway/agentgateway                                           |
| Documentation | https://agentgateway.dev/docs/                                                         |
| Model catalog | https://agentgateway.dev/model-catalog                                                 |
| Cost catalog  | https://agentgateway.dev/docs/kubernetes/latest/documentation/llm/cost-controls/costs/ |
| API reference | https://agentgateway.dev/docs/kubernetes/latest/reference/api/                         |
| Helm values   | https://agentgateway.dev/docs/kubernetes/latest/reference/helm/agentgateway/           |
| Analytics     | `https://agentgateway.<domain>/ui/llm/analytics`                                       |
| Logs          | `https://agentgateway.<domain>/ui/llm/logs`                                            |
| Config dump   | `https://agentgateway.<domain>/config_dump`                                            |
| Endpoints     | `https://ai.<domain>/v1`                                                               |
|               | `https://agentgateway.<domain>/`                                                       |

OpenAI-compatible gateway that puts any number of OpenAI-compatible providers behind one endpoint. Provider endpoints and credentials live in the gateway; clients get virtual keys and see one model catalog.

## Installation

```sh
cd stacks/ai
pulumi config set agentgateway:enabled true
pulumi config set --path 'agentgateway:providers.ollama.baseUrl' 'http://ollama.ollama:11434/v1'
pulumi config set --path 'agentgateway:providers.ollama.models["gemma4"].rates.input' 0
pulumi config set --path 'agentgateway:providers.ollama.models["gemma4"].rates.output' 0
pulumi config set --path 'agentgateway:providers.opencode.baseUrl' 'https://opencode.ai/inference/openai/v1'
pulumi config set --path 'agentgateway:providers.opencode.models["deepseek-v4.1-flash"].rates.input' 0.12
pulumi config set --path 'agentgateway:providers.opencode.models["deepseek-v4.1-flash"].rates.output' 0.48
# OpenCode Go is a separate provider on the /go/ path and needs a session id
pulumi config set --path 'agentgateway:providers.opencode-go.baseUrl' 'https://opencode.ai/inference/go/openai/v1'
pulumi config set --path 'agentgateway:providers.opencode-go.models["deepseek-v4.1-flash"].rates.input' 0.12
pulumi config set --path 'agentgateway:providers.opencode-go.models["deepseek-v4.1-flash"].rates.output' 0.48
pulumi config set --path 'agentgateway:providers.opencode-go.requestHeaders.x-opencode-session' 'orangelab-gateway'
pulumi config set agentgateway:clients open-webui,opencode
pulumi config set --secret agentgateway:opencode/apiKey <provider-key>
pulumi config set --secret agentgateway:opencode-go/apiKey <provider-key>
pulumi up
```

Ollama needs no key; the `opencode/apiKey` and `opencode-go/apiKey` secrets are only required for providers that authenticate.

## Providers and models

`agentgateway:providers` maps a provider name to its endpoint, provider type, headers and models:

| Provider      | `baseUrl`                                    | Client model                      |
| ------------- | -------------------------------------------- | --------------------------------- |
| `ollama`      | `http://ollama.ollama:11434/v1`              | `ollama/gemma4`                   |
| `opencode`    | `https://opencode.ai/inference/openai/v1`    | `opencode/deepseek-v4.1-flash`    |
| `opencode-go` | `https://opencode.ai/inference/go/openai/v1` | `opencode-go/deepseek-v4.1-flash` |

The name is arbitrary. `baseUrl` can point at an in-cluster service or an external API; it must be an OpenAI-compatible `/v1` endpoint. Clients request `<provider>/<model>`; the prefix is stripped before the request reaches the upstream.

`models` is a map keyed by upstream model name; each entry may carry analytics `rates` (USD per 1M tokens; omitted rates are zero) and `limits` (such as `context`). `providerType` defaults to `OpenAI` and selects the `AgentgatewayModel.spec.provider` type; it can be any value from the agentgateway provider list (`Anthropic`, `Gemini`, `Bedrock`, `VertexAI`, …). Provider-specific settings for native types are not exposed yet.

`clientPrefix` overrides that first half, so several providers can publish one
namespace — one Hermes profile per provider, all reachable as `hermes/<profile>`:

```yaml
agentgateway:providers:
    alice:
        baseUrl: http://hermes.hermes:8642/p/alice/v1
        clientPrefix: hermes
        models: [alice]
```

Each provider keeps its own `baseUrl` and key; only the client-visible label
changes. Two providers that would publish the same id are rejected at preview.

Every provider's API key is a separate secret, named `<provider>/apiKey`:

```sh
pulumi config set --secret agentgateway:opencode/apiKey <provider-key>
```

Providers without a key, like Ollama, skip the auth header.

The declared provider models are the allow-list. `/v1/models` lists exactly the declared models and virtual models, and requests for anything else fail.

A provider hosted by another component in this stack — the agent's OpenAI-compatible API — is declared the same way, but its credential is minted by the gateway instead of set by you, because the gateway is the only client: enabling both components is enough, no `<provider>/apiKey` secret to create.

```sh
pulumi config set --path 'agentgateway:providers.hermes.baseUrl' 'http://hermes.hermes:8642/v1'
pulumi config set --path 'agentgateway:providers.hermes.models[0]' 'hermes-agent'
```

The generated credential is exported for the hosting component (`apps.hermes.apiServerKey`).
An agent that serves several profiles declares one provider per profile, named
after it and pointed at its `/p/<profile>/v1` path; see [hermes](../hermes/hermes.md).

OpenCode serves the same model IDs from two paths, and the path selects the bill: `/inference/go/openai/v1` draws on a Go subscription, `/inference/openai/v1` charges the Console pay-as-you-go balance. Declare each as its own provider (`opencode-go` and `opencode`) with the same Console API key under `<provider>/apiKey`. Go also requires an `x-opencode-session` header from non-agent clients; set it under `providers.opencode-go.requestHeaders` so it applies only to that provider's models. Provider `requestHeaders` are static values and replace a client-sent header of the same name.

## Virtual models

Virtual models publish a stable client-facing name and route to concrete models. The configured name is the model id clients send and may contain `/`, so `default` and `hermes/marta` can coexist. Targets use the same `<provider>/<model>` names as the provider config:

```yaml
agentgateway:virtualModels:
    default:
        targets:
            - model: opencode/deepseek-v4.1-flash
    coder:
        targets:
            - model: opencode/deepseek-v4.1-flash
    reviewer:
        targets:
            - model: opencode/deepseek-v4.1-flash
    private:
        targets:
            - model: kubeai/selfforge
```

`default`, `coder`, and `reviewer` point at DeepSeek V4.1 Flash 1214; `private` points at the local selfforge model so requests stay on the cluster. The default strategy is `failover`; add `priority` to order fallback targets or `weight` for a `weighted` split. Virtual models must be public and cannot set their own policies. Set the structure with `pulumi config set --path` or in your stack file.

Failover evicts on 5xx and connection failures by default. To also fail over on
other responses and retry the request on the next priority, list comma-separated
extra status codes:

```sh
pulumi config set agentgateway:retryStatusCodes 402,123
pulumi up
```

This adds a health policy to concrete models (evicting for 30s, with
`consecutiveFailures: 1`) and a gateway retry policy (one retry) for those
codes plus 5xx. For example, a 402 from a wallet-empty routstrd target evicts
it so subsequent requests use its OpenCode fallback; the failing request itself
can still return `insufficient_balance`. Eviction state is held in gateway
memory, so after the target is funded requests may keep using the fallback
until the eviction expires.

## Virtual keys

Pulumi generates one key per client in `agentgateway:clients`. The keys are not stored in the cluster; the gateway keeps SHA-256 hashes in a ConfigMap.

Retrieve a key in your terminal:

```sh
pulumi stack output --show-secrets --json | jq -r '.apps.agentgateway.apiKeys'
```

Point an OpenAI-compatible client at `https://ai.<domain>/v1` with the key:

```sh
curl https://ai.<domain>/v1/chat/completions \
    -H "Authorization: Bearer <virtual-key>" \
    -H "Content-Type: application/json" \
    -d '{"model":"ollama/gemma4","messages":[{"role":"user","content":"Hello"}]}'
```

Provider credentials never leave the gateway's Secrets. Revoking a client means removing its key from `agentgateway:clients` and redeploying.

## Dashboard

The dashboard is read-only in Kubernetes mode. It runs in dump mode, so the navigation is limited to Models, Client Setup, Listeners, Routes, Policies, and CEL Playground. Open `/ui/llm/analytics` directly for the token and spend charts, or `/ui/llm/logs` for request logs.

Virtual API keys are not shown in the UI: the cluster only stores their SHA-256 hashes. Retrieve the raw keys from `apps.agentgateway.apiKeys` as shown above.

Agentgateway's admin interface binds to loopback, so a small Caddy sidecar exposes `/ui`, `/api`, and `/config_dump`. The read-only UI needs the config dump to render the model inventory. Destructive admin endpoints (`/logging`, `/debug`, `/quitquitquit`) stay inside the pod.

The request log uses a SQLite database in the proxy pod's temporary volume. History is lost when the pod restarts; Prometheus metrics provide the durable view. Prompt and completion content is stored in that database (`frontendPolicies.accessLog.database.llm: full`), so the Logs page shows full conversations.

Costs and model metadata live on each model definition under its provider. The component generates the agentgateway model catalog from them, grouped by `providerType`:

```yaml
agentgateway:providers:
    opencode:
        baseUrl: https://opencode.ai/inference/openai/v1
        models:
            deepseek-v4.1-flash:
                rates: { input: '0.12', output: '0.48', cacheRead: '0.0024' }
                limits: { context: 1048576 }
            gemma4: {}
```

Rates are USD per 1M tokens; omitted `rates` default to zero. `limits.context` is reported by `/v1/models` as `context_window`/`context_length`, which clients use to size prompts. Numeric rate values are normalized to strings, including `inputAudio`, `outputAudio`, and values inside `cacheWriteDetails`.

Providers with the same `providerType` and upstream model name share one catalog entry; if they specify different costs the deploy fails rather than silently picking one. Weighted and conditional virtual models report the smallest target limits; failover virtual models do so from agentgateway v1.8.1.

### Pocket ID

The dashboard is private by default. To restrict it to Pocket ID groups, deploy once so the endpoint exists, then from `stacks/ai`:

```sh
pulumi config set agentgateway:auth/allowedGroups admin,agentgateway-admin
./components/agentgateway/pocket-agentgateway.sh
# apply the clientId/clientSecret commands printed by the script, then:
pulumi config set agentgateway:auth pocket
pulumi up
```

The groups must already exist in Pocket ID. The API endpoint stays on virtual keys and does not use OIDC.

If the script returns `401 not_signed_in`, the core stack's `pocket:apiKey` is missing, expired, or belongs to a non-admin. Create a new key under **Administration → API Keys** and set it in the repository root:

```sh
pulumi config set pocket:apiKey <key> --secret
```

## Advanced

Prompt guard and MCP server examples: [`spec/agentgateway.md`](../../../../spec/agentgateway.md).

## Limitations

- Requires the Traefik routing provider.
- The dashboard database is per-pod and ephemeral.
- Providers must expose an OpenAI-compatible API.
- Any valid virtual key can call any declared model; per-client model restrictions are not configured.
