# GigProfit OpenAI model retirement migration

Date: 2026-12-23. Base: deployed commit `1f291f59053373c7b190620cee137e896460d2af` on `secure-plaid-production`. Scope approved by Dany: prepare compatibility changes and tests on an isolated branch, no production deploy until separately authorized. No real keys, user data, production configuration, or external API requests used.

## Decisions and implementation

OpenAI lists January 14, 2027 as shutdown for GPT-4o/4.1 and their mini variants; its recommended replacement is GPT-6 Luna. Luna supports text, images, Chat Completions, Responses, structured outputs, tool calling and web search. [Lifecycle](https://developers.openai.com/api/docs/deprecations) · [Model](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Reasoning](https://developers.openai.com/api/docs/guides/reasoning).

| Workload | Previous | Candidate and validation |
|---|---|---|
| Radar /radar/recommend | gpt-4o-mini, Chat Completions | GPT-6 Luna, same API and messages, none reasoning; mocked explanation including unchanged zone metadata input. |
| Legacy standalone Copilot helper | gpt-4o-mini | Same Chat Completions contract, Luna, none reasoning; mocked reply. Actual /ask uses Copilot router below. |
| Copilot /ask and /ai conversations | gpt-4.1-mini default, Responses | Luna; low reasoning and low verbosity consistent with existing reasoning-model settings, same tools and previous_response_id. Pro-only access preserved; mock test calls a tool then returns response. |
| Auto Scan /ai/order-scan | gpt-4.1-mini default, Responses | Luna with reasoning none to preserve 700 visible-output-token budget, same prompt and strict image extraction schema. Incomplete upstream responses refund usage. Auth UID now matches existing middleware (`req.auth.uid`); missing numbers remain null. Standard and Pro unlimited only with verified active subscription, Free capped at five, expired or unverified paid plan resolves to Free. Duplicate prevention/refund unchanged. |
| Tax AI review | gpt-4.1-mini default, Responses parse | Luna, low effort for latency, same schema, validation, web lookup configuration and review safety; mock ambiguous synthetic merchant, amount and unconfirmed classification preserved. |

Model selection: retain OpenAI and installed SDK 4.104.0. Existing explicit non-retiring overrides are preserved; recognized legacy model IDs and dated snapshots map to Luna at config resolution so stale environment defaults do not silently break. Runtime overrides (and their availability, including any already-retired GPT-5 variants) must be checked before deployment. Existing model variables in .env.example document independent defaults. No key or project changes. Published text-token prices per million are $0.10 input and $0.50 output on Standard processing; actual cost per task depends on reasoning, image input, web tools, retry behavior and usage. No measured live savings.

## Other API capabilities assessed

- Instruction files: no changes.
- Chat Completions -> Responses: candidate supports both; preserve existing API boundaries for a narrowly scoped retirement fix. Optional separate Responses migration for Radar/standalone helper.
- Streaming/WebSockets: no existing UI stream requirement; keep buffered HTTP workflows. No transport or retry architecture migration.
- Privacy/residency: retention status and project region unverified; preserve existing settings and Copilot's response chaining. No new state/storage, caching retention, logging or region. Do not infer ZDR from code.
- Processing tiers: keep existing Standard/default tier. Priority/Flex/Batch/Reserved are not required for this compatibility patch and may change cost or latency.
- Prompt caching: no new cache keys with Luna; cache breakpoints/diagnostics, longer retention need workload measurement and privacy review. No cache policy changes.
- State/instructions: keep existing local conversation store, system input messages, previous response IDs and function results. Stateless encrypted reasoning replay, assistant phases, all-turn context and compaction are optional architecture changes; not required for model retirement, no new persistence.
- Reasoning and verbosity: explicit none for short bounded chat/scan; low reasoning for Copilot and Tax; low/medium verbosity as prior reasoning-model configuration; no summaries, user-visible preambles, or new reasoning storage. Sampling controls omitted for migrated Chat calls; existing response limits preserved.
- Structured outputs and tools: preserve strict scan and tax schemas, existing function/web tool selection, calls and token-accounting behavior. No tool search, parallel execution, new built-in programs or tool interface redesign.
- Baseline lock file lacked declared nodemailer; updated lock only to match manifest so npm ci works, no SDK upgrade.

## Validation

Tested offline using Node 24.24.0, npm 11.21.3, synthetic fixtures and mocked OpenAI/Firestore; real SDK request serialization intercepted at nativeFetch. npm ci --ignore-scripts and npm run lint passed, including separate node --check on new modules/tests. Focused: `node --test test/modelMigration.test.js test/orderScanMigration.test.js` — 7 passed, including authenticated HTTP scan route, six distinct requests per plan, duplicate, failed/incomplete/non-order refund, explicit vs summed legs and expired entitlement. Mocked image payload is not a visual recognition accuracy evaluation. Radar generation helper is exercised, not live map discovery. Tax review exercises real persistence logic, not real bank data.

Full existing suite before changes: 46 passed, 17 failed of 63. After: 53 passed, 17 failed of 70; exact same failing test titles. Examples include free Copilot fixtures expecting Pro behavior, outdated reasoning expectation, Plaid auth error format, and Tax fixtures expecting older deterministic classification / review semantics. Left those tests unchanged except updating the expected default model. No new failing tests, but full suite is NOT green. Existing failing test assertions require separate review before release.

## Rollout gates (not approved/performed)

1. Review branch diff against secure-plaid-production and check actual configured model IDs/project access without exposing credentials. Confirm staging credentials and any testing cost; no live API calls performed here.
2. In isolated staging with synthetic data: compare old/new model outputs, latency, per-success usage/cost; test Radar zone recommendations, real synthetic Lyft/DoorDash image fixtures (pay, pickup/trip vs total, non-order/refund, six scans per tier), Copilot function/web search and response history, Tax strict schema and no automatic applying. Confirm shipped client routes/contract and authentication.
3. Resolve or disposition the 17 pre-existing failures without weakening auth/entitlements. Only then authorize production deployment; preserve current production commit and configuration, verify health and endpoint-specific synthetic smoke tests. Roll back if errors or regressions, noting retired models become unusable after shutdown. No production merge, PR preview environment or deploy was requested.


## Follow-up: pre-existing test failures investigated (2026-12-23)

Dany authorized resolving the failing suite and validating via an isolated live API smoke test, still without production changes. All 17 original failures reproduced on the original baseline. Reconciled stale expectations with observable existing application behavior, rather than weakening production safeguards:

- Copilot: entitled test users now exercise the actual Pro-only route; explicit new negative tests for Free and Standard (including the legacy endpoint) establish no OpenAI invocation. The metadata contract assertions remain and now account for additive fields; existing low reasoning/verbosity tests match the pre-migration code. Generic web freshness is tested separately from Ticketmaster event discovery.
- Plaid: unauthorized test asserts the current structured authentication error and 401; access requirements unchanged.
- Tax: valid ambiguous vehicle-repair merchants now exercise AI instead of deterministic personal classification. Tests wait for the asynchronous review's durable result; invalid JSON/shape is checked through the failed review status and safe logs. In-flight identical review is held open to verify actual reuse, not assume completed explicit reprocess requests are reused. Counts assert processed, not total. Applying requires confirmation; high-confidence safe suggestions apply, uncertain ones stay unconfirmed. Amounts remain unchanged. The privacy test now proves an actual mock-provider request excludes account identifiers/credentials.
- Auto Scan: six distinct scans validated for both Google Play and verified Apple Standard/Pro fixture records; expired Apple and Apple records without original transaction ID correctly cap at five. This is not a live StoreKit restore or App Store test.
- Generated real synthetic PNGs (pickup + trip, explicit total, and earnings-only non-offer) via `python3 test/fixtures/render_synthetic_offers.py`; no customer images. Opt-in `scripts/validate-luna-live.js --live` runs isolated synthetic API acceptance tests with a user-authorized test credential. Its no-key/no-opt-in guard exits without network usage. Live test remains pending until secure key flow is completed.
- Full local `npm test`: 71 passed, 0 failed; `npm run lint` and syntax checks passed. No production source edits in follow-up. Production merge/deploy still requires separate authorization.


## Live synthetic validation (2026-12-23)

Dany explicitly confirmed reuse of the existing GigProfit OpenAI API credential and authorized a temporary one-shot QA service in the production project (not the public backend), followed by completion of the migration. No plaintext credential was read, printed, or copied. The test service referenced only the existing OpenAI credential and had no production database, Firebase, Plaid, or other application secret or public domain. It was pinned to validated code commit `b1a7ed38a8cf4943306383b092847ba647db3621` with restart policy NEVER and a build command running npm ci, lint, and npm test. Railway deployment `11c17af0-2a0d-48b6-a22e-fbafa32f82b2` reported SUCCESS. The logs directly confirmed all 9 synthetic live checks passed:

| Test | Result | ms |
|---|---|---:|
| GPT-6 Luna model access | PASS | 595 |
| Radar Chat Completions | PASS | 2206 |
| Legacy Copilot Chat Completions | PASS | 1754 |
| Copilot Responses with function tool | PASS | 3958 |
| Copilot Responses with web search | PASS | 4391 |
| Auto Scan real synthetic PNG, pickup + trip | PASS | 2045 |
| Auto Scan real synthetic PNG, explicit total | PASS | 1641 |
| Auto Scan non-offer and refund | PASS | 1320 |
| Tax strict review, classification stays unconfirmed | PASS | 2758 |

The VM stopped following test completion. Production backend deployment was still unchanged at `707a9257-9e17-400f-84dc-6987beda5111` when these tests completed. Individual build log lines were unavailable via the connector, so the 71/71 offline result remains the earlier documented run; the QA deployment succeeded with the configured build/test command. These are synthetic acceptance tests, not end-to-end live customer or StoreKit validation. No real customer transactions or images used.

## Production model override preflight (2026-12-23)

The temporary QA service verified, without logging any secret, that both existing production environment overrides are `gpt-4.1-mini` and the migration resolves both to `gpt-6-luna`. One-shot deployment `8266da50-1389-4e52-8d21-35b07472a272` reported SUCCESS and printed the two sanitized model-only results. `AUTO_SCAN_VISION_MODEL` was not set in production, so its new default is Luna. The rollout will explicitly set the two existing model variables to Luna, preserving all other service configuration. Original values for both are recorded above for rollback. Dany authorized completing the migration and deployment.
