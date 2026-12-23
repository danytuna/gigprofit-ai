import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createOrderScanUsageStore, createUniversalOrderScanRouter } from "../universalOrderScanRouter.js";
import { createRequireFirebaseAuth } from "../requireFirebaseAuth.js";

const NOW = new Date("2026-12-23T18:00:00Z");
function memoryFirestore(users) {
  const docs = new Map(Object.entries(users).map(([uid, data]) => ["users/" + uid, data]));
  const snap = (ref) => ({ exists: docs.has(ref.path), data: () => docs.get(ref.path) });
  const set = (ref, value, options) => docs.set(ref.path, options?.merge ? { ...docs.get(ref.path), ...value } : value);
  const collection = (path) => ({ doc(id) { assert.ok(id); return ref(path + "/" + id); } });
  const ref = (path) => ({ path, collection: (name) => collection(path + "/" + name), get: async () => snap({ path }), set: async (data, options) => set({ path }, data, options) });
  return { collection, docs, async runTransaction(work) {
    return work({ get: async (r) => snap(r), set, create: (r,v) => { assert.ok(!docs.has(r.path)); set(r,v); }, delete: (r) => docs.delete(r.path) });
  } };
}
const paid = (plan) => ({ plan, subscriptionStatus: "active", subscriptionSource: "google-play-verified", subscriptionExpiresAt: "2027-01-01T00:00:00Z" });
const applePaid = (plan) => ({ plan, subscriptionStatus: "active", subscriptionSource: "storekit-verified-jws", subscriptionOriginalTransactionId: "synthetic-storekit-id", subscriptionExpiresAt: "2027-01-01T00:00:00Z" });
const offer = { foundOrder: true, platform: "Lyft", pay: 12, totalMiles: null, totalMinutes: null, pickupMiles: 2, pickupMinutes: 5, tripMiles: 4, tripMinutes: 12, pickupAddress: null, dropoffAddress: null, dataCompleteness: "complete", confidence: 0.99, explanation: "Main offer is $12", rawVisibleOfferText: "$12 • $30/hr • pickup 2 mi, 5 min; trip 4 mi, 12 min" };

test("Auto Scan real HTTP route: auth, schema, pay, legs, tier limits, duplicates, refund and retry", async (t) => {
  const firestore = memoryFirestore({
    free: {}, standard: paid("standard"), pro: paid("pro"), expired: { ...paid("pro"), subscriptionExpiresAt: "2026-01-01T00:00:00Z" },
    appleStandard: applePaid("standard"), applePro: applePaid("pro"),
    appleExpired: { ...applePaid("standard"), subscriptionExpiresAt: "2026-01-01T00:00:00Z" },
    appleUnverified: { ...applePaid("pro"), subscriptionOriginalTransactionId: null },
  });
  const usageStore = createOrderScanUsageStore({ firestore, admin: { firestore: { FieldValue: { serverTimestamp: () => NOW.toISOString() } } }, now: () => NOW });
  const requests = [];
  const openaiClient = { responses: { async create(request) {
    requests.push(request);
    assert.equal(request.model, "gpt-6-luna");
    assert.deepEqual(request.reasoning, { effort: "none" });
    assert.equal(request.max_output_tokens, 700);
    assert.equal(request.text.format.strict, true);
    assert.equal(request.text.format.schema.additionalProperties, false);
    const image = request.input[1].content[1];
    assert.match(image.image_url, /^data:image\/png;base64,/);
    assert.equal(image.detail, "high");
    const id = Buffer.from(image.image_url.split(",")[1], "base64").toString();
    if (id === "fail") throw new Error("Synthetic upstream error");
    if (id === "truncated") return { status: "incomplete", output_text: JSON.stringify(offer) };
    if (id === "not-order") return { status: "completed", output_text: JSON.stringify({ ...offer, foundOrder: false, pay: null, dataCompleteness: "not_order", pickupMiles: null, pickupMinutes: null, tripMiles: null, tripMinutes: null }) };
    if (id === "explicit-total") return { status: "completed", output_text: JSON.stringify({ ...offer, totalMiles: 7, totalMinutes: 20 }) };
    return { status: "completed", output_text: JSON.stringify(offer) };
  } } };
  const app = express(); app.use(express.json());
  app.use("/ai", createRequireFirebaseAuth({ verifyIdToken: async (token) => ({ uid: token }) }), createUniversalOrderScanRouter({ model: "gpt-6-luna", openaiClient, hasOpenAIKey: true, usageStore, logger: { info() {}, error() {} } }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const post = async (uid, image) => {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/ai/order-scan", {
      method: "POST", headers: { "Content-Type": "application/json", ...(uid ? { Authorization: "Bearer " + uid } : {}) },
      body: JSON.stringify({ imageBase64: Buffer.from(image).toString("base64"), mimeType: "image/png", timezoneIdentifier: "America/New_York" }),
    });
    return [res.status, await res.json()];
  };
  assert.equal((await post("", "unauth"))[0], 401);
  assert.equal(requests.length, 0);
  const [status, result] = await post("free", "offer-1");
  assert.equal(status, 200); assert.equal(result.pay, 12); assert.equal(result.totalMiles, 6); assert.equal(result.totalMinutes, 17);
  assert.equal(result.scanCount, 1);
  assert.equal((await post("free", "offer-1"))[0], 409);
  assert.equal(requests.length, 1);
  for (const label of ["fail", "truncated"]) {
    assert.equal((await post("free", label))[0], 502);
    assert.equal((await post("free", label))[0], 502); // not held as a duplicate
  }
  const [nonStatus, nonOffer] = await post("free", "not-order");
  assert.equal(nonStatus, 200); assert.equal(nonOffer.pay, null); assert.equal(nonOffer.totalMiles, null); assert.equal(nonOffer.scanCount, null);
  for (let i = 2; i <= 5; i++) assert.equal((await post("free", "offer-" + i))[0], 200);
  assert.equal((await post("free", "offer-6"))[0], 429);
  for (const uid of ["standard", "pro", "expired", "appleStandard", "applePro", "appleExpired", "appleUnverified"]) {
    const limited = ["expired", "appleExpired", "appleUnverified"].includes(uid);
    for (let i = 1; i <= 6; i++) assert.equal((await post(uid, "offer-" + i))[0], limited && i === 6 ? 429 : 200, uid + " scan " + i);
    assert.equal(firestore.docs.get("users/" + uid + "/dailyUsage/2026-12-23").scanCount, limited ? 5 : 6);
  }
  const [totalStatus, explicit] = await post("pro", "explicit-total");
  assert.equal(totalStatus, 200); assert.equal(explicit.totalMiles, 7); assert.equal(explicit.totalMinutes, 20);
  assert.equal(firestore.docs.get("users/free/dailyUsage/2026-12-23").scanCount, 5);
  assert.equal(firestore.docs.get("users/standard/dailyUsage/2026-12-23").scanCount, 6);
  assert.equal(firestore.docs.get("users/pro/dailyUsage/2026-12-23").scanCount, 7);
});
