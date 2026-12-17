import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import {
  ensureAutomaticDiscount,
  seedSampleRules,
  syncCartRulesToMetafield,
} from "../utils/syncRules.server";

export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const { rules } = await syncCartRulesToMetafield(admin);
  return { rules };
};

export const action = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");

  try {
    if (intent === "seed") {
      const { rules } = await seedSampleRules(admin);
      const discount = await ensureAutomaticDiscount(admin);
      return { ok: true, message: `Seeded ${rules.length} sample rules and activated "${discount.title}".`, rules };
    }

    const { rules } = await syncCartRulesToMetafield(admin);
    const discount = await ensureAutomaticDiscount(admin);
    return { ok: true, message: `Synced ${rules.length} rules. Discount "${discount.title}" is ${discount.status}.`, rules };
  } catch (err) {
    return { ok: false, error: err?.message || "Failed to sync rules." };
  }
};

export default function Index() {
  const { rules: initialRules } = useLoaderData();
  const fetcher = useFetcher();
  const isSubmitting = fetcher.state !== "idle";
  const rules = fetcher.data?.rules ?? initialRules ?? [];

  return (
    <s-page heading="Smart Cart Rules Engine">
      <s-section heading="Sync & Activate">
        <s-paragraph>
          Merchants create and edit <strong>Cart Rule</strong> metaobjects in
          Shopify Admin (Content → Metaobjects) without code changes. Click below
          to sync active rules to the Shopify Function and ensure the Automatic
          App Discount is active.
        </s-paragraph>

        <s-stack direction="inline" gap="base">
          <fetcher.Form method="post">
            <input type="hidden" name="intent" value="sync" />
            <s-button type="submit" variant="primary" {...(isSubmitting ? { loading: true } : {})}>
              Sync Rules &amp; Activate Discount
            </s-button>
          </fetcher.Form>

          <fetcher.Form method="post">
            <input type="hidden" name="intent" value="seed" />
            <s-button type="submit" {...(isSubmitting ? { loading: true } : {})}>
              Seed 3 Sample Rules
            </s-button>
          </fetcher.Form>
        </s-stack>

        {fetcher.data?.message && (
          <s-banner tone="success" heading="Updated">
            {fetcher.data.message}
          </s-banner>
        )}
        {fetcher.data?.error && (
          <s-banner tone="critical" heading="Error">
            {fetcher.data.error}
          </s-banner>
        )}
      </s-section>

      <s-section heading={`Synced Cart Rules (${rules.length})`}>
        {rules.length === 0 ? (
          <s-paragraph>
            No Cart Rules found yet. Click &ldquo;Seed 3 Sample Rules&rdquo; or
            create a Cart Rule in Content → Metaobjects.
          </s-paragraph>
        ) : (
          <s-stack direction="block" gap="base">
            {rules.map((rule) => (
              <s-box
                key={rule.id}
                padding="base"
                borderWidth="base"
                borderRadius="base"
              >
                <s-stack direction="inline" gap="base">
                  <strong>{rule.title}</strong>
                  <s-badge tone={rule.active ? "success" : "subdued"}>
                    {rule.active ? "Active" : "Disabled"}
                  </s-badge>
                  <s-badge>{rule.rule_type}</s-badge>
                  <s-badge>Priority: {rule.priority}</s-badge>
                  <s-badge>{rule.stacking_mode}</s-badge>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
