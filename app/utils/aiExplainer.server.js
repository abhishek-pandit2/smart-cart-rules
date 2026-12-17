const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const DEFAULT_MODEL = "claude-3-5-haiku-latest";
const AI_TIMEOUT_MS = 2500;

/**
 * Build a deterministic, customer-friendly fallback explanation when AI is
 * unavailable, disabled, or times out.
 *
 * @param {object} payload
 * @returns {string}
 */
export function buildFallbackExplanation({
  appliedRules = [],
  totalSavings = 0,
  currency = "USD",
} = {}) {
  if (!appliedRules.length) {
    return "";
  }

  const ruleNames = appliedRules
    .map((r) => (typeof r === "string" ? r : r?.title))
    .filter(Boolean);
  const uniqueNames = [...new Set(ruleNames)];
  const savingsNum = Number(totalSavings || 0);

  if (savingsNum > 0 && uniqueNames.length > 0) {
    return `You saved ${currency} ${savingsNum.toFixed(2)} with ${uniqueNames.join(" & ")}.`;
  }
  if (uniqueNames.length > 0) {
    return `Applied cart offer: ${uniqueNames.join(" & ")}.`;
  }
  return "A smart cart discount was applied to your order.";
}

/**
 * Call Anthropic Messages API to explain applied cart rules in 1 short sentence.
 * Always resolves with HTTP-safe `{ explanation, source }` and never throws.
 *
 * @param {object} payload
 * @returns {Promise<{ explanation: string | null, source: "ai" | "fallback" | "none" }>}
 */
export async function explainCartDiscounts(payload = {}) {
  const {
    cartLines = [],
    appliedRules = [],
    totalSavings = 0,
    currency = "USD",
  } = payload;

  if (!Array.isArray(appliedRules) || appliedRules.length === 0) {
    return { explanation: null, source: "none" };
  }

  const fallback = buildFallbackExplanation({
    appliedRules,
    totalSavings,
    currency,
  });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { explanation: fallback, source: "fallback" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const promptContext = JSON.stringify({
      currency,
      totalSavings,
      appliedRules,
      items: cartLines.slice(0, 10).map((item) => ({
        title: item.title,
        quantity: item.quantity,
        discount: item.discount || 0,
      })),
    });

    const response = await fetch(ANTHROPIC_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || DEFAULT_MODEL,
        max_tokens: 90,
        system:
          "You are a concise ecommerce cart assistant. Given the cart items and applied discount rules, write 1 short, friendly sentence (max 25 words) explaining why the customer got their discount (e.g., 'You got 1 free item because...'). Use only facts from the JSON. Do not use markdown.",
        messages: [
          {
            role: "user",
            content: `Explain this cart discount in 1 short sentence:\n${promptContext}`,
          },
        ],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { explanation: fallback, source: "fallback" };
    }

    const data = await response.json();
    const text = data?.content?.[0]?.text?.trim();
    if (!text) {
      return { explanation: fallback, source: "fallback" };
    }

    return { explanation: text, source: "ai" };
  } catch {
    return { explanation: fallback, source: "fallback" };
  } finally {
    clearTimeout(timer);
  }
}
