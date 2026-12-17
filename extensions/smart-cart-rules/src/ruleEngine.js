import {
  DiscountClass,
  ProductDiscountSelectionStrategy,
} from '../generated/api';

/**
 * Extract normalized product tags from Shopify Function `hasTags` or test fixture `tags`.
 * @param {object} product
 * @returns {Set<string>}
 */
function getProductTags(product) {
  const tags = new Set();
  if (!product) return tags;

  if (Array.isArray(product.hasTags)) {
    for (const entry of product.hasTags) {
      if (entry?.hasTag && entry.tag) {
        tags.add(String(entry.tag).toLowerCase());
      }
    }
  }
  if (Array.isArray(product.tags)) {
    for (const t of product.tags) {
      if (t) tags.add(String(t).toLowerCase());
    }
  }
  return tags;
}

/**
 * Extract collection memberships from Shopify Function `inCollections` or test fixture `collectionIds`.
 * @param {object} product
 * @returns {Set<string>}
 */
function getProductCollections(product) {
  const cols = new Set();
  if (!product) return cols;

  if (Array.isArray(product.inCollections)) {
    for (const entry of product.inCollections) {
      if (entry?.isMember && entry.collectionId) {
        cols.add(String(entry.collectionId));
      }
    }
  }
  if (Array.isArray(product.collectionIds)) {
    for (const id of product.collectionIds) {
      if (id) cols.add(String(id));
    }
  }
  return cols;
}

/**
 * Determine whether a cart line is a sale item (compareAtPrice > current price).
 * @param {object} line
 * @returns {boolean}
 */
function isSaleItem(line) {
  const unitPrice = Number(line?.cost?.amountPerQuantity?.amount ?? 0);
  const compareAt = Number(line?.cost?.compareAtAmountPerQuantity?.amount ?? 0);
  return compareAt > 0 && compareAt > unitPrice;
}

/**
 * Check if a rule is active on `today` (YYYY-MM-DD).
 * @param {object} rule
 * @param {string|undefined} today
 * @returns {boolean}
 */
function isRuleActiveForDate(rule, today) {
  if (!rule || rule.active !== true) return false;
  if (!today) return true;

  const current = String(today).slice(0, 10);
  if (rule.start_date) {
    const start = String(rule.start_date).slice(0, 10);
    if (current < start) return false;
  }
  if (rule.end_date) {
    const end = String(rule.end_date).slice(0, 10);
    if (current > end) return false;
  }
  return true;
}

/**
 * Check if a line matches a rule's tag/collection conditions (any match when provided).
 * @param {object} line
 * @param {object} rule
 * @returns {boolean}
 */
function lineMatchesConditions(line, rule) {
  const product = line?.merchandise?.product;
  if (!product) return false;

  const tags = getProductTags(product);
  const collections = getProductCollections(product);

  const reqTags = Array.isArray(rule.condition_tags)
    ? rule.condition_tags.map((t) => String(t).toLowerCase()).filter(Boolean)
    : [];
  const reqCols = Array.isArray(rule.condition_collection_ids)
    ? rule.condition_collection_ids.map(String).filter(Boolean)
    : [];

  if (reqTags.length === 0 && reqCols.length === 0) {
    return true;
  }

  const tagMatch = reqTags.some((t) => tags.has(t));
  const colMatch = reqCols.some((c) => collections.has(c));
  return tagMatch || colMatch;
}

/**
 * Check if a line is excluded by rule-level exclusion flags/tags.
 * @param {object} line
 * @param {object} rule
 * @returns {boolean}
 */
function isLineExcludedByRule(line, rule) {
  const product = line?.merchandise?.product;
  if (!product) return true;

  if (rule.exclude_gift_cards && product.isGiftCard) {
    return true;
  }
  if (rule.exclude_sale_items && isSaleItem(line)) {
    return true;
  }

  const excludedTags = Array.isArray(rule.excluded_tags)
    ? rule.excluded_tags.map((t) => String(t).toLowerCase()).filter(Boolean)
    : [];
  if (excludedTags.length > 0) {
    const productTags = getProductTags(product);
    if (excludedTags.some((t) => productTags.has(t))) {
      return true;
    }
  }

  return false;
}

/**
 * Build a Shopify discount value object from rule reward settings, capped safely.
 * @param {object} rule
 * @param {number} maxAmount
 * @returns {object|null}
 */
function buildDiscountValue(rule, maxAmount) {
  const rewardType = rule.reward_type || 'percentage';
  const rawValue = Number(rule.reward_value ?? 0);

  if (rewardType === 'free_item') {
    return { percentage: { value: 100 } };
  }
  if (rewardType === 'percentage') {
    const pct = Math.max(0, Math.min(100, rawValue));
    if (pct <= 0) return null;
    return { percentage: { value: pct } };
  }
  if (rewardType === 'fixed') {
    const amount = Math.max(0, Math.min(maxAmount, rawValue));
    if (amount <= 0) return null;
    return { fixedAmount: { amount: amount.toFixed(2) } };
  }
  return null;
}

/**
 * Parse rules array from shop metafield (supports jsonValue or raw JSON string value).
 * @param {object} shop
 * @returns {Array<object>}
 */
function parseRules(shop) {
  const metafield = shop?.metafield;
  if (!metafield) return [];
  if (Array.isArray(metafield.jsonValue)) return metafield.jsonValue;
  if (typeof metafield.value === 'string') {
    try {
      const parsed = JSON.parse(metafield.value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Evaluate smart cart rules against a Shopify Function input payload.
 * Returns Shopify `operations` plus `appliedRules` metadata for logging/testing.
 *
 * @param {object} input
 * @returns {{ operations: Array<object>, appliedRules: Array<object> }}
 */
export function evaluateRules(input) {
  const lines = input?.cart?.lines ?? [];
  if (!lines.length) {
    return { operations: [], appliedRules: [] };
  }

  const discountClasses = input?.discount?.discountClasses ?? [];
  if (!discountClasses.includes(DiscountClass.Product)) {
    return { operations: [], appliedRules: [] };
  }

  const today = input?.shop?.localTime?.date;
  const allRules = parseRules(input?.shop);
  const activeRules = allRules
    .filter((r) => isRuleActiveForDate(r, today))
    .sort((a, b) => Number(a.priority ?? 100) - Number(b.priority ?? 100));

  if (!activeRules.length) {
    return { operations: [], appliedRules: [] };
  }

  // 1. Collect globally excluded line IDs from `exclusion` rules
  const globallyExcludedLineIds = new Set();
  for (const rule of activeRules) {
    if (rule.rule_type !== 'exclusion') continue;
    for (const line of lines) {
      if (isLineExcludedByRule(line, rule) || lineMatchesConditions(line, rule)) {
        globallyExcludedLineIds.add(line.id);
      }
    }
  }

  // 2. Track per-line conflict state (exclusive vs stackable) and remaining value
  const lineState = new Map();
  for (const line of lines) {
    lineState.set(line.id, {
      exclusiveLocked: false,
      remainingAmount: Number(line?.cost?.subtotalAmount?.amount ?? 0),
    });
  }

  const cartSubtotal = Number(input?.cart?.cost?.subtotalAmount?.amount ?? 0);
  const candidates = [];
  const appliedRules = [];

  for (const rule of activeRules) {
    if (rule.rule_type === 'exclusion') continue;

    const stackingMode = rule.stacking_mode === 'stackable' ? 'stackable' : 'exclusive';
    const minCartValue = Number(rule.min_cart_value ?? 0);
    if (minCartValue > 0 && cartSubtotal < minCartValue) {
      continue;
    }

    const eligibleLines = lines.filter((line) => {
      if (globallyExcludedLineIds.has(line.id)) return false;
      const state = lineState.get(line.id);
      if (!state || state.exclusiveLocked || state.remainingAmount <= 0) return false;
      if (isLineExcludedByRule(line, rule)) return false;
      return true;
    });

    if (!eligibleLines.length) continue;

    const ruleTargets = [];
    let ruleValue = null;

    if (rule.rule_type === 'bogo') {
      const buyQty = Math.max(1, Number(rule.bogo_buy_qty ?? 1));
      const getQty = Math.max(1, Number(rule.bogo_get_qty ?? 1));
      const groupSize = buyQty + getQty;
      const minQty = Number(rule.min_quantity ?? 0);

      for (const line of eligibleLines) {
        if (!lineMatchesConditions(line, rule)) continue;
        if (minQty > 0 && line.quantity < minQty) continue;

        const freeQty = Math.floor(line.quantity / groupSize) * getQty;
        if (freeQty <= 0) continue;

        const unitPrice = Number(line?.cost?.amountPerQuantity?.amount ?? 0);
        const maxDiscount = unitPrice * freeQty;
        const val = buildDiscountValue(
          { ...rule, reward_type: rule.reward_type || 'free_item' },
          maxDiscount,
        );
        if (!val) continue;

        candidates.push({
          message: rule.title || 'BOGO Discount',
          targets: [{ cartLine: { id: line.id, quantity: freeQty } }],
          value: val,
        });

        const state = lineState.get(line.id);
        if (stackingMode === 'exclusive') {
          state.exclusiveLocked = true;
        }
        const approxSaved =
          val.percentage
            ? (maxDiscount * val.percentage.value) / 100
            : Number(val.fixedAmount?.amount ?? 0);
        state.remainingAmount = Math.max(0, state.remainingAmount - approxSaved);

        appliedRules.push({
          id: rule.id,
          title: rule.title,
          rule_type: rule.rule_type,
          lineId: line.id,
          discountedQty: freeQty,
        });
      }
      continue;
    }

    if (rule.rule_type === 'tiered_gift') {
      const minQty = Number(rule.min_quantity ?? 0);
      const totalEligibleQty = eligibleLines.reduce((sum, l) => sum + l.quantity, 0);
      if (minQty > 0 && totalEligibleQty < minQty) continue;

      const targetLine = rule.free_item_variant_id
        ? eligibleLines.find((l) => l.merchandise?.id === rule.free_item_variant_id)
        : eligibleLines.find((l) => lineMatchesConditions(l, rule));

      if (!targetLine) continue;

      const unitPrice = Number(targetLine?.cost?.amountPerQuantity?.amount ?? 0);
      const val = buildDiscountValue(
        { ...rule, reward_type: rule.reward_type || 'free_item' },
        unitPrice,
      );
      if (!val) continue;

      candidates.push({
        message: rule.title || 'Tiered Gift',
        targets: [{ cartLine: { id: targetLine.id, quantity: 1 } }],
        value: val,
      });

      const state = lineState.get(targetLine.id);
      if (stackingMode === 'exclusive') {
        state.exclusiveLocked = true;
      }
      const approxSaved =
        val.percentage
          ? (unitPrice * val.percentage.value) / 100
          : Number(val.fixedAmount?.amount ?? 0);
      state.remainingAmount = Math.max(0, state.remainingAmount - approxSaved);

      appliedRules.push({
        id: rule.id,
        title: rule.title,
        rule_type: rule.rule_type,
        lineId: targetLine.id,
        discountedQty: 1,
      });
      continue;
    }

    if (rule.rule_type === 'bundle_discount') {
      const reqTags = Array.isArray(rule.condition_tags)
        ? rule.condition_tags.map((t) => String(t).toLowerCase()).filter(Boolean)
        : [];
      const reqCols = Array.isArray(rule.condition_collection_ids)
        ? rule.condition_collection_ids.map(String).filter(Boolean)
        : [];
      const minQty = Math.max(1, Number(rule.min_quantity ?? 1));

      // All specified tags/collections must be satisfied across eligible lines
      const allTagsMet = reqTags.every((tag) =>
        eligibleLines.some(
          (l) => l.quantity >= minQty && getProductTags(l.merchandise?.product).has(tag),
        ),
      );
      const allColsMet = reqCols.every((col) =>
        eligibleLines.some(
          (l) => l.quantity >= minQty && getProductCollections(l.merchandise?.product).has(col),
        ),
      );

      if (!allTagsMet || !allColsMet) continue;

      const matchingLines = eligibleLines.filter(
        (l) => l.quantity >= minQty && lineMatchesConditions(l, rule),
      );
      if (!matchingLines.length) continue;

      for (const line of matchingLines) {
        const state = lineState.get(line.id);
        const val = buildDiscountValue(rule, state.remainingAmount);
        if (!val) continue;

        ruleTargets.push({ cartLine: { id: line.id } });
        ruleValue = val;

        if (stackingMode === 'exclusive') {
          state.exclusiveLocked = true;
        }
        const approxSaved =
          val.percentage
            ? (state.remainingAmount * val.percentage.value) / 100
            : Number(val.fixedAmount?.amount ?? 0);
        state.remainingAmount = Math.max(0, state.remainingAmount - approxSaved);
      }

      if (ruleTargets.length && ruleValue) {
        candidates.push({
          message: rule.title || 'Bundle Discount',
          targets: ruleTargets,
          value: ruleValue,
        });
        appliedRules.push({
          id: rule.id,
          title: rule.title,
          rule_type: rule.rule_type,
          lineIds: ruleTargets.map((t) => t.cartLine.id),
        });
      }
    }
  }

  if (!candidates.length) {
    return { operations: [], appliedRules: [] };
  }

  return {
    operations: [
      {
        productDiscountsAdd: {
          candidates,
          selectionStrategy: ProductDiscountSelectionStrategy.All,
        },
      },
    ],
    appliedRules,
  };
}
