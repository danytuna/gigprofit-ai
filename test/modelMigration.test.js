import assert from "node:assert/strict";
import test from "node:test";
import { resolveOpenAIModel, requestRadarExplanation } from "../openaiModelConfig.js";
import { requestCopilotReply, createOpenAIClient } from "../aiCopilot.js";
import { buildConfigFromEnv, buildResponsesCreateParams, processConversationAsk } from "../aiCopilotRouter.js";
import { createAICopilotStore } from "../aiCopilotStore.js";
import { buildTaxConfigFromEnv, buildTaxReviewResponsesParams, runTaxAiReview } from "../taxAiService.js";
import { createTaxStore } from "../taxStore.js";

const MODEL = "gpt-6-luna";
const logger = { info() {}, error() {}, warn() {} };

test("retired aliases and snapshots migrate while explicit alternative remains", () => {
  for (const value of [undefined, "", "gpt-4o-mini", "gpt-4o-mini-2024-07-18", "gpt-4.1-mini", "gpt-4.1-mini-2025-04-14", "gpt-4o", "gpt-4.1"]) {
    assert.equal(resolveOpenAIModel(value), MODEL);
  }
  assert.equal(resolveOpenAIModel("gpt-6.1-terra"), "gpt-6.1-terra");
  assert.equal(buildConfigFromEnv({}).model, MODEL);
  assert.equal(buildConfigFromEnv({ OPENAI_COPILOT_MODEL: "gpt-4.1-mini" }).model, MODEL);
  assert.equal(buildTaxConfigFromEnv({ OPENAI_COPILOT_MODEL: "gpt-4o-mini" }).model, MODEL);
  assert.equal(buildTaxConfigFromEnv({ AI_TAX_MODEL: "gpt-6.1-terra", OPENAI_COPILOT_MODEL: MODEL }).model, "gpt-6.1-terra");
});

test("Radar preserves zone data and returns explanation through Chat Completions", async () => {
  const messages = [{ role: "user", content: "Uptown, 2 miles, expected estimate $18–24/hour" }];
  const reply = await requestRadarExplanation({ chat: { completions: { async create(request) {
    assert.equal(request.model, MODEL);
    assert.equal(request.reasoning_effort, "none");
    assert.equal("temperature" in request, false);
    assert.deepEqual(request.messages, messages);
    return { choices: [{ message: { content: "Best move now: Uptown" } }] };
  } } } }, messages);
  assert.equal(reply, "Best move now: Uptown");
});

test("legacy standalone Copilot uses the replacement and preserves response", async () => {
  const output = await requestCopilotReply({ payload: { prompt: "Help", mode: "general" }, logger,
    openaiClient: { chat: { completions: { async create(request) {
      assert.equal(request.model, MODEL);
      assert.equal(request.reasoning_effort, "none");
      assert.equal(request.stream, false);
      assert.ok(request.messages.some((m) => m.content.includes("Help")));
      return { choices: [{ message: { content: "Ready" } }] };
    } } } },
  });
  assert.equal(output.reply, "Ready");
});

test("Copilot Luna uses supported reasoning, tools and previous response ID", async () => {
  const config = buildConfigFromEnv({ AI_WEB_SEARCH_ENABLED: "false" });
  const store = createAICopilotStore({ mode: "memory", config });
  const conversation = await store.createConversation("test-pro", {});
  const requests = [];
  const response = await processConversationAsk({
    store, logger, uid: "test-pro", conversationId: conversation.id, plan: "pro", config,
    question: "What do my recent orders say?", appContext: { orders: [{ pay: 14, miles: 5, minutes: 18 }] },
    openaiClient: { responses: { async create(request) {
      requests.push(request);
      if (requests.length === 1) return { id: "resp_mock1", output: [{ type: "function_call", call_id: "mock_call", name: "get_recent_orders_summary", arguments: "{}" }] };
      return { id: "resp_mock2", output_text: "Review your recent order totals.", output: [], usage: { input_tokens: 12, output_tokens: 6, total_tokens: 18 } };
    } } },
  });
  assert.equal(response.status, 200);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.model, MODEL);
    assert.deepEqual(request.reasoning, { effort: "low" });
    assert.deepEqual(request.text, { verbosity: "low" });
  }
  assert.equal(requests[1].previous_response_id, "resp_mock1");
  assert.equal(requests[1].input[0].call_id, "mock_call");
  assert.deepEqual(response.body.toolNames, ["get_recent_orders_summary"]);
  assert.equal(response.body.reply, "Review your recent order totals.");
  const rejected = await processConversationAsk({ store, logger, uid: "test-pro", conversationId: conversation.id, plan: "standard", config, question: "Help", openaiClient: null });
  assert.equal(rejected.status, 403);
});

test("Tax Luna preserves strict schema and saves a suggestion without changing transaction amount/classification", async () => {
  const config = buildTaxConfigFromEnv({ AI_WEB_SEARCH_ENABLED: "false" });
  const store = createTaxStore({ mode: "memory" });
  const transaction = { id: "tx-mock", merchantName: "Fictional Motor Repair", originalName: "Fictional Motor Repair", date: "2026-06-15", amount: 37.42, classification: "needs_review", pending: false, isIncome: false };
  await store.upsertTransaction("test-tax", transaction);
  let calls = 0;
  const review = await runTaxAiReview({
    uid: "test-tax", store, logger, config, reviewId: "mock-review", year: 2026, transactions: [transaction],
    openaiClient: { responses: { async parse(request) {
      calls++;
      assert.equal(request.model, MODEL);
      assert.deepEqual(request.reasoning, { effort: "low" });
      assert.equal(request.text.format.strict, true);
      assert.equal(request.text.format.name, "gigprofit_tax_review_suggestions");
      const input = JSON.parse(request.input[1].content[0].text);
      assert.equal(input.transactions[0].amount, 37.42);
      return { output_parsed: { suggestions: [{ transactionId: "tx-mock", classification: "business", deductibility: "needs_review", taxCategory: "Repairs and maintenance", businessUsePercentage: null, confidence: 0.75, reason: "Verify business use", requiresUserReview: true, flags: [], transactionType: "expense", merchantIdentity: null, webLookupUsed: false, source: "ai" }] } };
    } } },
  });
  assert.equal(calls, 1);
  assert.equal(review.status, "completed");
  assert.equal(review.suggestions.length, 1);
  assert.equal(review.suggestions[0].transactionId, "tx-mock");
  assert.equal(review.suggestions[0].requiresUserReview, true);
  const saved = await store.getTransaction("test-tax", "tx-mock");
  assert.equal(saved.amount, 37.42);
  assert.equal(saved.classification, "needs_review");
});

test("installed SDK serializes Luna Chat and Responses requests, including web-search and schema controls", async () => {
  // SDK transport is stubbed completely: no real API key or external calls.
  const calls = [];
  const client = createOpenAIClient({ apiKey: "synthetic-test-key", logger, nativeFetch: async (url, init) => {
    const path = new URL(typeof url === "string" ? url : url.url || String(url)).pathname;
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    const result = path.endsWith("/chat/completions")
      ? { choices: [{ message: { content: "Best move now: Uptown" } }] }
      : { id: "resp_mock", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: '{"suggestions":[]}' }] }] };
    return new Response(JSON.stringify(result), { status: 200, headers: { "content-type": "application/json" } });
  } });
  assert.equal(await requestRadarExplanation(client, [{ role: "user", content: "Uptown" }]), "Best move now: Uptown");
  const taxParams = buildTaxReviewResponsesParams({ model: MODEL, transactions: [], webSearchEnabled: true });
  const parsed = await client.responses.parse(taxParams);
  assert.deepEqual(parsed.output_parsed, { suggestions: [] });
  assert.equal(calls[0].path, "/v1/chat/completions");
  assert.equal(calls[0].body.reasoning_effort, "none");
  assert.equal(calls[1].path, "/v1/responses");
  assert.equal(calls[1].body.model, MODEL);
  assert.equal(calls[1].body.text.format.strict, true);
  assert.equal(calls[1].body.tools[0].type, "web_search");
  assert.deepEqual(calls[1].body.reasoning, { effort: "low" });

  const params = buildResponsesCreateParams({ model: MODEL, input: [{ role: "user", content: "Search the web" }], tools: [{ type: "web_search" }], toolChoice: "required" });
  await client.responses.create(params);
  assert.equal(calls[2].body.tool_choice, "required");
  assert.equal(calls[2].body.tools[0].type, "web_search");
});
