// OpenAI's recommended replacement for the GPT-4o/4.1 mini retirement.
export const DEFAULT_OPENAI_MODEL = "gpt-6-luna";

// Translate only the retiring IDs covered by this migration, including snapshots.
// Keep explicit unrelated overrides intact; no provider or account changes.
const RETIRING_MODEL = /^(?:gpt-4o-mini|gpt-4\.1-mini|gpt-4o|gpt-4\.1)(?:-\d{4}-\d{2}-\d{2})?$/i;
export function resolveOpenAIModel(configured) {
  const model = String(configured || "").trim();
  return !model || RETIRING_MODEL.test(model) ? DEFAULT_OPENAI_MODEL : model;
}

export function isLuna(model) {
  return /^gpt-6-luna(?:$|-)/i.test(String(model || "").trim());
}

// With Luna, explicitly use non-reasoning mode for bounded, latency-sensitive
// explanations. Omit sampling controls rather than risk unsupported options.
export function chatExplanationParams(messages) {
  const model = DEFAULT_OPENAI_MODEL;
  return { model, reasoning_effort: "none", messages };
}

export async function requestRadarExplanation(client, messages) {
  const response = await client.chat.completions.create(chatExplanationParams(messages));
  return response.choices?.[0]?.message?.content ?? "No recommendation generated.";
}
