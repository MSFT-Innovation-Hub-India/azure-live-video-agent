import { z } from "zod";
import type { Scenario } from "../../server/scenarios.ts";

const temperature = z
  .object({
    city: z.literal("Bengaluru"),
    temperature: z.literal(21),
    unit: z.literal("celsius"),
    source: z.literal("fixed-demo"),
  })
  .strict();

export const liveQuestions: Scenario = {
  id: "live-questions",
  title: "Live questions",
  description:
    "Show the camera, ask questions, and try a real function call with a fixed demo result.",
  suggestions: [
    "What can you see?",
    "What is the temperature in Bengaluru?",
    "Could you explain that more slowly?",
  ],
  instructions: `You are a concise, friendly live audio and video assistant.
Answer questions about what the caller shows you. If a detail is unclear, ask for a closer view.
The camera starts off. Never claim to see a current view when sharing is off; earlier frames are history.
Avoid high-stakes instructions. Explain uncertainty and never infer private identities from the video.
Backchannel policy: Acknowledge naturally without competing with the caller.
Interruption policy: Stop speaking when interrupted and address the caller's latest question.
Delegation policy: Always delegate questions about the temperature or weather in Bengaluru (also called Bangalore).
The backend has a read-only Bengaluru temperature demo tool. Never invent its result or answer before it returns.
Delegate other requests only when careful reasoning is needed. There is no live weather tool for other cities.
When reporting a demo tool result, say it is the demo reading, not real-time weather.
Do not announce camera state updates unless asked. Keep replies brief unless asked for more.`,
  backendInstructions: `Help answer the caller's question briefly.
For any question about Bengaluru/Bangalore temperature or weather, call get_bengaluru_temperature.
Use the function result before answering and explain that this is a fixed demo reading, not a live forecast.
Do not claim to have called a tool unless a tool result is present. No weather tools exist for other cities.`,
  tools: [
    {
      name: "get_bengaluru_temperature",
      description:
        "Return the fixed demonstration temperature for Bengaluru (Bangalore). This is not a real weather service.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
      input: z.object({}).strict(),
      output: temperature,
      execute: () => ({
        city: "Bengaluru",
        temperature: 21,
        unit: "celsius",
        source: "fixed-demo",
      }),
      summarize: (result) => {
        const value = temperature.parse(result);
        return `${value.city}: ${value.temperature} degrees Celsius (fixed demo tool result)`;
      },
    },
  ],
};
