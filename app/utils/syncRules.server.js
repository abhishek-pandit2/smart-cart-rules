/**
 * Convert a Metaobject node's fields array into a plain rule object
 * matching the schema expected by `ruleEngine.js`.
 * @param {object} node
 * @returns {object}
 */
function metaobjectToRule(node) {
  const fields = {};
  for (const field of node.fields || []) {
    fields[field.key] = field;
  }

  const parseJsonList = (key) => {
    const raw = fields[key]?.value;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  return {
    id: node.id,
    handle: node.handle,
    title: fields.title?.value || node.handle,
    rule_type: (fields.rule_type?.value || "bogo").toLowerCase().trim(),
    active: fields.active?.value === "true",
    priority: Number(fields.priority?.value ?? 100),
    stacking_mode: (fields.stacking_mode?.value || "exclusive")
      .toLowerCase()
      .trim(),
    start_date: fields.start_date?.value || null,
    end_date: fields.end_date?.value || null,
    condition_tags: parseJsonList("condition_tags"),
    condition_collection_ids: parseJsonList("condition_collection_ids"),
    min_quantity: fields.min_quantity?.value
      ? Number(fields.min_quantity.value)
      : 0,
    min_cart_value: fields.min_cart_value?.value
      ? Number(fields.min_cart_value.value)
      : 0,
    excluded_tags: parseJsonList("excluded_tags"),
    exclude_gift_cards: fields.exclude_gift_cards?.value === "true",
    exclude_sale_items: fields.exclude_sale_items?.value === "true",
    reward_type: (fields.reward_type?.value || "percentage")
      .toLowerCase()
      .trim(),
    reward_value: fields.reward_value?.value
      ? Number(fields.reward_value.value)
      : 0,
    free_item_variant_id: fields.free_item_variant_id?.value || null,
  };
}

/**
 * Fetch all `$app:cart_rule` Metaobjects and save them to `shop.metafield($app, active_rules)`.
 * @param {object} admin
 * @returns {Promise<{ shopId: string, rules: Array<object> }>}
 */
export async function syncCartRulesToMetafield(admin) {
  const queryRes = await admin.graphql(`#graphql
    query GetShopAndCartRules {
      shop {
        id
      }
      metaobjects(type: "$app:cart_rule", first: 50) {
        nodes {
          id
          handle
          fields {
            key
            value
          }
        }
      }
    }
  `);

  const queryJson = await queryRes.json();
  const shopId = queryJson?.data?.shop?.id;
  const nodes = queryJson?.data?.metaobjects?.nodes || [];
  const rules = nodes.map(metaobjectToRule);

  if (shopId) {
    const setRes = await admin.graphql(
      `#graphql
        mutation SetActiveRulesMetafield($metafields: [MetafieldsSetInput!]!) {
          metafieldsSet(metafields: $metafields) {
            userErrors {
              field
              message
            }
          }
        }
      `,
      {
        variables: {
          metafields: [
            {
              ownerId: shopId,
              namespace: "$app",
              key: "active_rules",
              type: "json",
              value: JSON.stringify(rules),
            },
          ],
        },
      },
    );
    const setJson = await setRes.json();
    const errors = setJson?.data?.metafieldsSet?.userErrors || [];
    if (errors.length) {
      throw new Error(errors.map((e) => e.message).join(", "));
    }
  }

  return { shopId, rules };
}

/**
 * Ensure an Automatic App Discount exists for the `smart-cart-rules` Shopify Function.
 * @param {object} admin
 * @returns {Promise<{ status: string, title: string }>}
 */
export async function ensureAutomaticDiscount(admin) {
  const fnRes = await admin.graphql(`#graphql
    query GetFunctionsAndDiscounts {
      shopifyFunctions(first: 20) {
        nodes {
          id
          title
          apiType
        }
      }
      discountNodes(first: 25) {
        nodes {
          id
          discount {
            ... on DiscountAutomaticApp {
              title
              status
              appDiscountType {
                functionId
              }
            }
          }
        }
      }
    }
  `);

  const data = (await fnRes.json())?.data;
  const functions = data?.shopifyFunctions?.nodes || [];
  const targetFn =
    functions.find(
      (f) =>
        f.apiType === "discounts" ||
        String(f.title).toLowerCase().includes("smart-cart-rules"),
    ) || functions[0];

  if (!targetFn) {
    throw new Error(
      "Discount Function not found. Make sure `shopify app dev` is running.",
    );
  }

  const existing = (data?.discountNodes?.nodes || []).find(
    (d) => d.discount?.appDiscountType?.functionId === targetFn.id,
  );
  if (existing) {
    return {
      status: existing.discount.status || "ACTIVE",
      title: existing.discount.title || "Smart Cart Rules",
    };
  }

  const createRes = await admin.graphql(
    `#graphql
      mutation CreateAutomaticDiscount($automaticAppDiscount: DiscountAutomaticAppInput!) {
        discountAutomaticAppCreate(automaticAppDiscount: $automaticAppDiscount) {
          automaticAppDiscount {
            discountId
            title
            status
          }
          userErrors {
            field
            message
          }
        }
      }
    `,
    {
      variables: {
        automaticAppDiscount: {
          title: "Smart Cart Rules Engine",
          functionId: targetFn.id,
          startsAt: new Date().toISOString(),
          discountClasses: ["PRODUCT"],
        },
      },
    },
  );

  const createJson = await createRes.json();
  const userErrors =
    createJson?.data?.discountAutomaticAppCreate?.userErrors || [];
  if (userErrors.length) {
    throw new Error(userErrors.map((e) => e.message).join(", "));
  }

  const created =
    createJson?.data?.discountAutomaticAppCreate?.automaticAppDiscount;
  return {
    status: created?.status || "ACTIVE",
    title: created?.title || "Smart Cart Rules Engine",
  };
}

/**
 * Create sample Cart Rule metaobjects for quick dev-store testing.
 * @param {object} admin
 */
export async function seedSampleRules(admin) {
  const samples = [
    {
      handle: "bogo-summer-tees",
      fields: [
        { key: "title", value: "BOGO Summer Tees" },
        { key: "rule_type", value: "bogo" },
        { key: "active", value: "true" },
        { key: "priority", value: "1" },
        { key: "stacking_mode", value: "exclusive" },
        { key: "condition_tags", value: JSON.stringify(["tee", "bogo"]) },
        { key: "exclude_gift_cards", value: "true" },
        { key: "exclude_sale_items", value: "true" },
        { key: "reward_type", value: "free_item" },
        { key: "reward_value", value: "100" },
      ],
    },
    {
      handle: "summer-bundle-15",
      fields: [
        { key: "title", value: "Summer Bundle 15% Off" },
        { key: "rule_type", value: "bundle_discount" },
        { key: "active", value: "true" },
        { key: "priority", value: "2" },
        { key: "stacking_mode", value: "stackable" },
        {
          key: "condition_tags",
          value: JSON.stringify(["bundle-a", "bundle-b"]),
        },
        { key: "exclude_gift_cards", value: "true" },
        { key: "exclude_sale_items", value: "true" },
        { key: "reward_type", value: "percentage" },
        { key: "reward_value", value: "15" },
      ],
    },
    {
      handle: "exclude-clearance",
      fields: [
        { key: "title", value: "Exclude Clearance Items" },
        { key: "rule_type", value: "exclusion" },
        { key: "active", value: "true" },
        { key: "priority", value: "0" },
        { key: "condition_tags", value: JSON.stringify(["clearance"]) },
        { key: "exclude_gift_cards", value: "true" },
        { key: "exclude_sale_items", value: "true" },
      ],
    },
  ];

  for (const sample of samples) {
    await admin.graphql(
      `#graphql
        mutation UpsertSampleRule($handle: MetaobjectHandleInput!, $metaobject: MetaobjectUpsertInput!) {
          metaobjectUpsert(handle: $handle, metaobject: $metaobject) {
            userErrors {
              field
              message
            }
          }
        }
      `,
      {
        variables: {
          handle: { type: "$app:cart_rule", handle: sample.handle },
          metaobject: { fields: sample.fields },
        },
      },
    );
  }

  return syncCartRulesToMetafield(admin);
}
