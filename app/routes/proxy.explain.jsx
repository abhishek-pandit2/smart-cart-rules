import { authenticate } from "../shopify.server";
import { explainCartDiscounts } from "../utils/aiExplainer.server";

export const action = async ({ request }) => {
  try {
    await authenticate.public.appProxy(request);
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
