import { describe, test, expect } from 'vitest';
import { DiscountClass } from '../generated/api';
import { evaluateRules } from '../src/ruleEngine';

/**
 * Helper to construct a realistic Shopify Function input JSON payload.
 */
function makeInput({
  today = '2026-12-16',
  rules = [],
  lines = [],
  subtotal = null,
  discountClasses = [DiscountClass.Product],
} = {}) {
  const computedSubtotal =
    subtotal ??
    lines.reduce((sum, l) => sum + Number(l.cost?.subtotalAmount?.amount ?? 0), 0);

  return {
    shop: {
      localTime: { date: today },
      metafield: { jsonValue: rules },
    },
    cart: {
      cost: { subtotalAmount: { amount: String(computedSubtotal.toFixed(2)) } },
      lines,
    },
    discount: { discountClasses },
  };
}

function makeLine({
  id = 'gid://shopify/CartLine/1',
  variantId = 'gid://shopify/ProductVariant/101',
  productId = 'gid://shopify/Product/101',
  quantity = 1,
  unitPrice = 20,
  compareAtPrice = null,
  isGiftCard = false,
  tags = [],
  collectionIds = [],
} = {}) {
  return {
    id,
    quantity,
    cost: {
      amountPerQuantity: { amount: String(unitPrice.toFixed(2)) },
      compareAtAmountPerQuantity: compareAtPrice
        ? { amount: String(compareAtPrice.toFixed(2)) }
        : null,
      subtotalAmount: { amount: String((unitPrice * quantity).toFixed(2)) },
    },
    merchandise: {
      __typename: 'ProductVariant',
      id: variantId,
      product: {
        id: productId,
        isGiftCard,
        hasTags: tags.map((tag) => ({ tag, hasTag: true })),
        inCollections: collectionIds.map((collectionId) => ({
          collectionId,
          isMember: true,
        })),
      },
    },
  };
}

describe('Smart Cart Rules Engine (12 Scenarios)', () => {
  test('1. Empty cart returns no operations', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r1',
          title: 'BOGO Tees',
          rule_type: 'bogo',
          active: true,
          priority: 1,
          condition_tags: ['tee'],
          reward_type: 'free_item',
        },
      ],
      lines: [],
    });

    const result = evaluateRules(input);
    expect(result.operations).toEqual([]);
    expect(result.appliedRules).toEqual([]);
  });

  test('2. Inactive rule is ignored', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r1',
          title: 'Inactive BOGO',
          rule_type: 'bogo',
          active: false,
          priority: 1,
          condition_tags: ['tee'],
          reward_type: 'free_item',
        },
      ],
      lines: [makeLine({ quantity: 2, tags: ['tee'] })],
    });

    const result = evaluateRules(input);
    expect(result.operations).toEqual([]);
  });

  test('3. Rule outside date range (expired or future) is ignored', () => {
    const input = makeInput({
      today: '2026-12-16',
      rules: [
        {
          id: 'r-expired',
          title: 'Expired Rule',
          rule_type: 'bogo',
          active: true,
          priority: 1,
          start_date: '2026-11-01',
          end_date: '2026-11-30',
          condition_tags: ['tee'],
          reward_type: 'free_item',
        },
        {
          id: 'r-future',
          title: 'Future Rule',
          rule_type: 'bogo',
          active: true,
          priority: 2,
          start_date: '2026-12-25',
          end_date: '2026-12-31',
          condition_tags: ['tee'],
          reward_type: 'free_item',
        },
      ],
      lines: [makeLine({ quantity: 2, tags: ['tee'] })],
    });

    const result = evaluateRules(input);
    expect(result.operations).toEqual([]);
  });

  test('4. BOGO standard (qty 2) discounts 1 unit 100%', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r-bogo',
          title: 'BOGO Tees',
          rule_type: 'bogo',
          active: true,
          priority: 1,
          condition_tags: ['tee'],
          reward_type: 'free_item',
        },
      ],
      lines: [makeLine({ id: 'line-1', quantity: 2, unitPrice: 25, tags: ['tee'] })],
    });

    const result = evaluateRules(input);
    const candidates = result.operations[0].productDiscountsAdd.candidates;
    expect(candidates).toHaveLength(1);
    expect(candidates[0].targets).toEqual([{ cartLine: { id: 'line-1', quantity: 1 } }]);
    expect(candidates[0].value).toEqual({ percentage: { value: 100 } });
  });

  test('5. BOGO quantity edge case (qty 5) discounts 2 units, leaves 3 full price', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r-bogo',
          title: 'BOGO Tees',
          rule_type: 'bogo',
          active: true,
          priority: 1,
          condition_tags: ['tee'],
          reward_type: 'free_item',
        },
      ],
      lines: [makeLine({ id: 'line-1', quantity: 5, unitPrice: 20, tags: ['tee'] })],
    });

    const result = evaluateRules(input);
    const candidate = result.operations[0].productDiscountsAdd.candidates[0];
    expect(candidate.targets).toEqual([{ cartLine: { id: 'line-1', quantity: 2 } }]);
    expect(candidate.value).toEqual({ percentage: { value: 100 } });
  });

  test('6. BOGO with qty 1 applies 0 free items', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r-bogo',
          title: 'BOGO Tees',
          rule_type: 'bogo',
          active: true,
          priority: 1,
          condition_tags: ['tee'],
          reward_type: 'free_item',
        },
      ],
      lines: [makeLine({ id: 'line-1', quantity: 1, tags: ['tee'] })],
    });

    const result = evaluateRules(input);
    expect(result.operations).toEqual([]);
  });

  test('7. Tiered gift applies only when min_cart_value is met', () => {
    const giftRule = {
      id: 'r-gift',
      title: 'Free Gift Over $50',
      rule_type: 'tiered_gift',
      active: true,
      priority: 1,
      min_cart_value: 50,
      free_item_variant_id: 'gid://shopify/ProductVariant/999',
      reward_type: 'free_item',
    };

    // Below threshold ($40)
    const belowInput = makeInput({
      rules: [giftRule],
      lines: [
        makeLine({ id: 'line-1', quantity: 1, unitPrice: 25 }),
        makeLine({
          id: 'line-gift',
          variantId: 'gid://shopify/ProductVariant/999',
          quantity: 1,
          unitPrice: 15,
          tags: ['gift'],
        }),
      ],
    });
    expect(evaluateRules(belowInput).operations).toEqual([]);

    // Above threshold ($65)
    const aboveInput = makeInput({
      rules: [giftRule],
      lines: [
        makeLine({ id: 'line-1', quantity: 2, unitPrice: 25 }),
        makeLine({
          id: 'line-gift',
          variantId: 'gid://shopify/ProductVariant/999',
          quantity: 1,
          unitPrice: 15,
          tags: ['gift'],
        }),
      ],
    });
    const aboveResult = evaluateRules(aboveInput);
    const candidate = aboveResult.operations[0].productDiscountsAdd.candidates[0];
    expect(candidate.targets).toEqual([{ cartLine: { id: 'line-gift', quantity: 1 } }]);
    expect(candidate.value).toEqual({ percentage: { value: 100 } });
  });

  test('8. Bundle discount requires all bundle tags to be present', () => {
    const bundleRule = {
      id: 'r-bundle',
      title: 'Summer Bundle 15% Off',
      rule_type: 'bundle_discount',
      active: true,
      priority: 1,
      condition_tags: ['bundle-a', 'bundle-b'],
      reward_type: 'percentage',
      reward_value: 15,
    };

    // Only bundle-a present -> no discount
    const partial = makeInput({
      rules: [bundleRule],
      lines: [makeLine({ id: 'line-a', quantity: 1, tags: ['bundle-a'] })],
    });
    expect(evaluateRules(partial).operations).toEqual([]);

    // Both bundle-a and bundle-b present -> 15% off both lines
    const complete = makeInput({
      rules: [bundleRule],
      lines: [
        makeLine({ id: 'line-a', quantity: 1, unitPrice: 30, tags: ['bundle-a'] }),
        makeLine({ id: 'line-b', quantity: 1, unitPrice: 40, tags: ['bundle-b'] }),
      ],
    });
    const res = evaluateRules(complete);
    const candidate = res.operations[0].productDiscountsAdd.candidates[0];
    expect(candidate.targets).toEqual([
      { cartLine: { id: 'line-a' } },
      { cartLine: { id: 'line-b' } },
    ]);
    expect(candidate.value).toEqual({ percentage: { value: 15 } });
  });

  test('9. Exclusions skip gift cards, sale items, and excluded tags', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r-excl',
          title: 'Exclude Clearance',
          rule_type: 'exclusion',
          active: true,
          priority: 1,
          condition_tags: ['clearance'],
        },
        {
          id: 'r-promo',
          title: '20% Off Regular Items',
          rule_type: 'bundle_discount',
          active: true,
          priority: 2,
          condition_tags: ['summer'],
          exclude_gift_cards: true,
          exclude_sale_items: true,
          reward_type: 'percentage',
          reward_value: 20,
        },
      ],
      lines: [
        makeLine({ id: 'gift-card', isGiftCard: true, tags: ['summer'], unitPrice: 50 }),
        makeLine({
          id: 'sale-item',
          unitPrice: 20,
          compareAtPrice: 30,
          tags: ['summer'],
        }),
        makeLine({ id: 'clearance-item', tags: ['summer', 'clearance'], unitPrice: 20 }),
        makeLine({ id: 'regular-item', tags: ['summer'], unitPrice: 40 }),
      ],
    });

    const res = evaluateRules(input);
    const candidate = res.operations[0].productDiscountsAdd.candidates[0];
    expect(candidate.targets).toEqual([{ cartLine: { id: 'regular-item' } }]);
  });

  test('10. Priority conflict: exclusive high-priority rule blocks lower-priority rule on same line', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r-low',
          title: '10% Off Stackable',
          rule_type: 'bundle_discount',
          active: true,
          priority: 2,
          stacking_mode: 'stackable',
          condition_tags: ['tee'],
          reward_type: 'percentage',
          reward_value: 10,
        },
        {
          id: 'r-high',
          title: '25% Off Exclusive',
          rule_type: 'bundle_discount',
          active: true,
          priority: 1,
          stacking_mode: 'exclusive',
          condition_tags: ['tee'],
          reward_type: 'percentage',
          reward_value: 25,
        },
      ],
      lines: [makeLine({ id: 'line-1', quantity: 1, unitPrice: 40, tags: ['tee'] })],
    });

    const res = evaluateRules(input);
    const candidates = res.operations[0].productDiscountsAdd.candidates;
    expect(candidates).toHaveLength(1);
    expect(candidates[0].message).toBe('25% Off Exclusive');
  });

  test('11. Stackable rules: two stackable rules both apply to the same line', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r-1',
          title: '10% Off VIP',
          rule_type: 'bundle_discount',
          active: true,
          priority: 1,
          stacking_mode: 'stackable',
          condition_tags: ['vip'],
          reward_type: 'percentage',
          reward_value: 10,
        },
        {
          id: 'r-2',
          title: '$5 Off Summer',
          rule_type: 'bundle_discount',
          active: true,
          priority: 2,
          stacking_mode: 'stackable',
          condition_tags: ['summer'],
          reward_type: 'fixed',
          reward_value: 5,
        },
      ],
      lines: [
        makeLine({
          id: 'line-1',
          quantity: 1,
          unitPrice: 50,
          tags: ['vip', 'summer'],
        }),
      ],
    });

    const res = evaluateRules(input);
    const candidates = res.operations[0].productDiscountsAdd.candidates;
    expect(candidates).toHaveLength(2);
    expect(candidates[0].message).toBe('10% Off VIP');
    expect(candidates[1].message).toBe('$5 Off Summer');
    expect(candidates[1].value).toEqual({ fixedAmount: { amount: '5.00' } });
  });

  test('12. Fixed discount is capped at remaining line value (never negative)', () => {
    const input = makeInput({
      rules: [
        {
          id: 'r-cap',
          title: '$100 Off',
          rule_type: 'bundle_discount',
          active: true,
          priority: 1,
          condition_tags: ['tee'],
          reward_type: 'fixed',
          reward_value: 100,
        },
      ],
      lines: [makeLine({ id: 'line-1', quantity: 1, unitPrice: 18, tags: ['tee'] })],
    });

    const res = evaluateRules(input);
    const candidate = res.operations[0].productDiscountsAdd.candidates[0];
    expect(candidate.value).toEqual({ fixedAmount: { amount: '18.00' } });
  });
});
