"use strict";
/**
 * Robot Orchestra — Eval & Tracing Harness: the price table (V2).
 *
 * Kevin's blueprint asks traces to carry a run's cost. Cost = REAL
 * token counts (returned by the provider clients since the V2 token
 * accounting change) × the per-model list prices below.
 *
 * Honesty rules:
 *  - This table is operator-editable CONFIG, captured from providers'
 *    public list prices on 2026-11-15 (USD per 1M tokens). It is an
 *    estimate source, not a billing source; the trace's cost note
 *    names this table so a reader knows exactly where a number came
 *    from.
 *  - A model with no entry prices to null — cost is then reported
 *    "cannot be measured", never guessed from a similar model.
 *  - Local Ollama inference has no metered per-token charge: cost 0,
 *    measured, handled by the tracer (not by this table).
 */

const PRICE_TABLE = Object.freeze({
  // provider -> model -> [input, output] USD per 1M tokens
  anthropic: Object.freeze({
    "claude-sonnet-4-5": [3, 15],
    "claude-opus-4-1": [15, 75],
    "claude-haiku-4-5": [1, 5],
  }),
  openai: Object.freeze({
    "gpt-5": [1.25, 10],
    "gpt-5-mini": [0.25, 2],
    "gpt-4.1": [2, 8],
  }),
  openrouter: Object.freeze({
    // OpenRouter prices vary per upstream model; only the free route
    // has a certain price. Everything else stays unpriced (null).
    "openrouter/free": [0, 0],
  }),
  xai: Object.freeze({
    "grok-4": [3, 15],
    "grok-4-fast": [0.2, 0.5],
  }),
  groq: Object.freeze({
    "llama-3.3-70b-versatile": [0.59, 0.79],
    "openai/gpt-oss-120b": [0.15, 0.6],
  }),
  mistral: Object.freeze({
    "mistral-large-latest": [2, 6],
    "mistral-small-latest": [0.1, 0.3],
  }),
  deepseek: Object.freeze({
    "deepseek-chat": [0.27, 1.1],
    "deepseek-reasoner": [0.55, 2.19],
  }),
  together: Object.freeze({
    "meta-llama/Llama-3.3-70B-Instruct-Turbo": [0.88, 0.88],
    "openai/gpt-oss-120b": [0.15, 0.6],
  }),
});

/** [inputPerMTok, outputPerMTok] for a provider/model, or null. */
function priceFor(provider, model) {
  if (!provider || !model) return null;
  const byModel = PRICE_TABLE[String(provider)];
  if (!byModel) return null;
  const entry = byModel[String(model)];
  return Array.isArray(entry) ? entry : null;
}

/**
 * USD cost of a run from real token counts, or null when it cannot be
 * measured (no usage, or no price for the model).
 */
function costForUsage(provider, model, usage) {
  if (!usage || typeof usage.input !== "number" || typeof usage.output !== "number") return null;
  const price = priceFor(provider, model);
  if (!price) return null;
  const usd = (usage.input * price[0] + usage.output * price[1]) / 1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

module.exports = { PRICE_TABLE, priceFor, costForUsage };
