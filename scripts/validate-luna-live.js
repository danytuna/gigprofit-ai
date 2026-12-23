// Opt-in live smoke tests. Never run this from npm test or on production data.
// The only remote service is OpenAI; all records, auth and images are synthetic.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import express from "express";
import { createOpenAIClient, requestCopilotReply } from "../aiCopilot.js";
import { requestRadarExplanation, DEFAULT_OPENAI_MODEL } from "../openaiModelConfig.js";
import { buildConfigFromEnv, processConversationAsk } from "../aiCopilotRouter.js";
import { createAICopilotStore } from "../aiCopilotStore.js";
import { buildTaxConfigFromEnv, runTaxAiReview } from "../taxAiService.js";
import { createTaxStore } from "../taxStore.js";
import { createUniversalOrderScanRouter } from "../universalOrderScanRouter.js";

if (!process.argv.includes("--live") || !process.env.OPENAI_API_KEY) {
  console.error("Live smoke test requires explicit --live and a configured test credential.");
  process.exit(2);
}
const logger = { info() {}, error() {}, warn() {} };
const client = createOpenAIClient({ apiKey: process.env.OPENAI_API_KEY, logger, timeout: 45000 });
const results = [];
const model = DEFAULT_OPENAI_MODEL;
const run = async (name, fn) => {
  const start = performance.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Math.round(performance.now() - start) });
  } catch (error) {
    // Never print request bodies, provider messages, credentials, or user data.
    results.push({ name, ok: false, ms: Math.round(performance.now() - start), code: error?.code || error?.name || "unknown", status: error?.status || null });
  }
};

await run("model-access", async () => {
  const result = await client.models.retrieve(model);
  assert.equal(result.id, model);
});
if (!results[0].ok) { console.log(JSON.stringify(results, null, 2)); process.exit(1); }

await run("radar-chat-completions", async () => {
  const reply = await requestRadarExplanation(client, [
    { role: "system", content: "Choose only one of the supplied synthetic neighborhoods. Do not invent market data. Begin Best move now:" },
    { role: "user", content: "Uptown: 2 mi, score 95, estimated $18-24/hour. South End: 8 mi, score 45, estimated $12-15/hour. Best move now?" },
  ]);
  assert.match(reply, /Uptown/i);
});

await run("legacy-copilot-chat-completions", async () => {
  const reply = await requestCopilotReply({ openaiClient: client, logger, payload: { prompt: "Explain what pay per mile means in one sentence.", mode: "general" } });
  assert.ok(reply.reply?.trim());
});

await run("copilot-responses-and-function-tool", async () => {
  const config = buildConfigFromEnv({ AI_WEB_SEARCH_ENABLED: "false" });
  const store = createAICopilotStore({ mode: "memory", config });
  const conversation = await store.createConversation("synthetic-pro", {});
  const result = await processConversationAsk({
    store, logger, uid: "synthetic-pro", conversationId: conversation.id, plan: "pro", config, openaiClient: client,
    question: "Use the recent orders summary to tell me the total pay for my two sample orders.",
    appContext: { orders: [{ pay: 14, miles: 5, minutes: 18 }, { pay: 10, miles: 3, minutes: 12 }] },
  });
  assert.equal(result.status, 200);
  assert.ok(result.body.reply?.trim());
  assert.ok(result.body.toolNames.includes("get_recent_orders_summary"));
  assert.match(result.body.reply, /24(?:\.00)?/);
});

await run("copilot-responses-web-search", async () => {
  const config = buildConfigFromEnv({ AI_WEB_SEARCH_ENABLED: "true" });
  const store = createAICopilotStore({ mode: "memory", config });
  const conversation = await store.createConversation("synthetic-pro", {});
  const result = await processConversationAsk({
    store, logger, uid: "synthetic-pro", conversationId: conversation.id, plan: "pro", config, openaiClient: client,
    question: "Search the web for the official OpenAI API model documentation for GPT-6 Luna. Give its model ID, citing the official page.",
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.usedWebSearch, true);
  assert.match(result.body.reply, /gpt-6-luna/i);
});

const reservations = new Set();
let count = 0;
const usageStore = {
  async reserve({ screenshotHash }) {
    if (reservations.has(screenshotHash)) return { status: "duplicate", scanCount: count, dateKey: "synthetic" };
    reservations.add(screenshotHash); count++;
    return { status: "reserved", scanCount: count, dateKey: "synthetic" };
  },
  async confirm() {},
  async refund({ screenshotHash }) { if (reservations.delete(screenshotHash)) count--; },
};
const app = express();
app.use(express.json({ limit: "3mb" }));
app.use("/ai", (req, _res, next) => { req.auth = { uid: "synthetic" }; next(); },
  createUniversalOrderScanRouter({ openaiClient: client, hasOpenAIKey: true, model, usageStore, logger }));
const server = await new Promise(resolve => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
try {
  async function scan(file) {
    const image = await readFile(new URL("../test/fixtures/" + file, import.meta.url));
    assert.equal(image.subarray(0,8).toString("hex"), "89504e470d0a1a0a");
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/ai/order-scan", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imageBase64: image.toString("base64"), mimeType: "image/png", timezoneIdentifier: "America/New_York" }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  await run("auto-scan-real-png-pickup-plus-trip", async () => {
    const value = await scan("lyft-legs.png");
    assert.equal(value.foundOrder, true); assert.equal(value.pay, 12);
    assert.equal(value.totalMiles, 6); assert.equal(value.totalMinutes, 17);
  });
  await run("auto-scan-real-png-explicit-total", async () => {
    const value = await scan("lyft-explicit-total.png");
    assert.equal(value.foundOrder, true); assert.equal(value.pay, 12);
    assert.equal(value.totalMiles, 7); assert.equal(value.totalMinutes, 20);
  });
  await run("auto-scan-non-offer-refunds", async () => {
    const before = count; const value = await scan("not-an-order.png");
    assert.equal(value.foundOrder, false);
    assert.equal(value.scanCount, null); assert.equal(count, before);
  });
} finally { await new Promise(resolve => server.close(resolve)); }

await run("tax-review-strict-output-unconfirmed", async () => {
  const store = createTaxStore({ mode: "memory" });
  const config = buildTaxConfigFromEnv({ AI_WEB_SEARCH_ENABLED: "false" });
  const transaction = { id: "tx-synthetic", merchantName: "Fictional Motor Repair", originalName: "Fictional Motor Repair", date: "2026-06-15", amount: 37.42, classification: "needs_review", pending: false, isIncome: false };
  await store.upsertTransaction("synthetic-tax", transaction);
  const review = await runTaxAiReview({ uid: "synthetic-tax", store, logger, config, reviewId: "synthetic-review", year: 2026, transactions: [transaction], openaiClient: client });
  assert.equal(review.status, "completed");
  assert.equal(review.suggestions.length, 1);
  assert.equal(review.suggestions[0].transactionId, transaction.id);
  const saved = await store.getTransaction("synthetic-tax", transaction.id);
  assert.equal(saved.amount, 37.42); assert.equal(saved.classification, "needs_review"); assert.equal(saved.userConfirmed, false);
});
console.log(JSON.stringify(results, null, 2));
process.exitCode = results.some(r => !r.ok) ? 1 : 0;
