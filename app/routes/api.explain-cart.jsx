import { explainCartDiscounts } from "../utils/aiExplainer.server";

export const action = async ({ request }) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  try {
    const payload = await request.json();
    const result = await explainCartDiscounts(payload);
    return Response.json(result, { status: 200 });
  } catch {
    return Response.json(
      {
        explanation: "A discount was applied to your cart.",
        source: "fallback",
      },
      { status: 200 },
    );
  }
};
