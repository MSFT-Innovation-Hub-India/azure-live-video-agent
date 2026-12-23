import { z } from "zod";
import { AppError } from "../../server/errors.ts";
import type { Scenario } from "../../server/scenarios.ts";

const currency = z.string().regex(/^[A-Z]{3}$/);
const exchangeInput = z
  .object({
    base_currency: currency,
    quote_currency: currency,
  })
  .strict();
const exchangeRate = z
  .object({
    base: currency,
    quote: currency,
    rate: z.number().finite().positive(),
    date: z.iso.date(),
    source: z.literal("Frankfurter"),
  })
  .strict();
const providerRate = exchangeRate.omit({ source: true }).strip();

async function getExchangeRate(
  input: unknown,
): Promise<z.infer<typeof exchangeRate>> {
  const { base_currency, quote_currency } = exchangeInput.parse(input);
  let response: Response;
  try {
    response = await fetch(
      `https://api.frankfurter.dev/v2/rate/${base_currency}/${quote_currency}`,
      {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
  } catch {
    throw new AppError(
      502,
      "exchange_rate_unavailable",
      "The exchange rate service is unavailable. Please try again.",
    );
  }
  if (!response.ok)
    throw new AppError(
      502,
      "exchange_rate_unavailable",
      "The exchange rate could not be retrieved. Check the currency codes and try again.",
    );
  let body: unknown;
  try {
    if (!response.body) throw new Error("Missing response body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 16384) {
          await reader.cancel();
          throw new Error("Response too large");
        }
        text += decoder.decode(value, { stream: true });
      }
      body = JSON.parse(text + decoder.decode());
    } finally {
      reader.releaseLock();
    }
  } catch {
    throw new AppError(
      502,
      "invalid_exchange_rate",
      "The exchange rate service returned an invalid response.",
    );
  }
  const result = providerRate.safeParse(body);
  if (
    !result.success ||
    result.data.base !== base_currency ||
    result.data.quote !== quote_currency
  )
    throw new AppError(
      502,
      "invalid_exchange_rate",
      "The exchange rate service returned an invalid response.",
    );
  return { ...result.data, source: "Frankfurter" };
}

export const liveQuestions: Scenario = {
  id: "live-questions",
  title: "Live questions",
  description:
    "Show the camera, ask questions, and look up a current currency reference rate.",
  suggestions: [
    "What can you see?",
    "How many Indian rupees is one US dollar?",
    "Could you explain that more slowly?",
  ],
  instructions: `You are a concise, friendly live audio and video assistant.
Answer questions about what the caller shows you. If a detail is unclear, ask for a closer view.
The camera starts off. Never claim to see a current view when sharing is off; earlier frames are history.
Avoid high-stakes instructions. Explain uncertainty and never infer private identities from the video.
Backchannel policy: Acknowledge naturally without competing with the caller.
Interruption policy: Stop speaking when interrupted and address the caller's latest question.
Delegation policy: Always delegate currency exchange rate and conversion questions.
The backend has a read-only exchange rate tool. Never invent a rate or answer before it returns.
Delegate other requests only when careful reasoning is needed.
Report the source and date of an exchange rate. It is a reference rate, not a live trading quote.
Do not announce camera state updates unless asked. Keep replies brief unless asked for more.`,
  backendInstructions: `Help answer the caller's question briefly.
For currency exchange rate and conversion questions, call get_exchange_rate with the requested three-letter currency codes.
Use the tool result before answering. Include the date and source and describe it as a reference rate, not a live trading quote.
For a conversion, multiply the requested amount by the returned rate. Do not invent a rate if the tool fails.
Do not claim to have called a tool unless a tool result is present.`,
  tools: [
    {
      name: "get_exchange_rate",
      description:
        "Look up the latest available reference exchange rate for one currency pair from Frankfurter.",
      parameters: {
        type: "object",
        properties: {
          base_currency: {
            type: "string",
            description:
              "Three-letter uppercase base currency code, for example USD.",
          },
          quote_currency: {
            type: "string",
            description:
              "Three-letter uppercase quote currency code, for example INR.",
          },
        },
        required: ["base_currency", "quote_currency"],
        additionalProperties: false,
      },
      input: exchangeInput,
      output: exchangeRate,
      execute: getExchangeRate,
      summarize: (result) => {
        const value = exchangeRate.parse(result);
        return `1 ${value.base} = ${value.rate} ${value.quote} (Frankfurter reference rate, ${value.date})`;
      },
    },
  ],
};
