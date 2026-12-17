# Smart Cart-Rules Engine — Architecture & Write-Up

## 1. Overview
This app implements a merchant-configurable **Smart Cart-Rules Engine** on Shopify:
1. **Metaobject (`$app:cart_rule`)** in Shopify Admin lets merchants create, edit, schedule, prioritize, and disable rules without code changes.
2. **Shopify Discount Function (`extensions/smart-cart-rules`)** reads synced rules from `shop.metafields.$app.active_rules` (`json`) and applies them deterministically at cart/checkout.
3. **AI Explainer (`POST /api/explain-cart` & App Proxy `/apps/smart-rules/explain`)** uses the Anthropic Messages API (`claude-3-5-haiku-latest`) to explain applied discounts in 1 friendly sentence inside the **Cart Drawer** (`extensions/smart-cart-banner`), with a deterministic fallback so the cart never breaks.

---

## 2. Rule Priority & Conflict Handling

Rules are evaluated in `extensions/smart-cart-rules/src/ruleEngine.js` in this order:
1. **Active & Date Filter:** Only rules with `active === true` and `start_date <= shop.localTime.date <= end_date` are kept.
2. **Priority Sorting:** Rules are sorted ascending by `priority` (`1` = highest priority, evaluated first).
3. **Global Exclusions:** Any active `exclusion` rule marks matching cart lines (e.g., `clearance` tag) as globally ineligible before any discount rule runs.
4. **Line-Level Exclusions:** Each rule can also exclude gift cards (`isGiftCard`), sale items (`compareAtAmountPerQuantity > amountPerQuantity`), and `excluded_tags`.
5. **Conflict Resolution (`exclusive` vs `stackable`):**
   - Each cart line tracks `{ exclusiveLocked, remainingAmount }`.
   - When an **`exclusive`** rule applies to a line, `exclusiveLocked` becomes `true`, preventing any lower-priority rule from modifying that line.
   - When a **`stackable`** rule applies, `exclusiveLocked` remains `false`, allowing subsequent `stackable` rules to also apply—capped at `remainingAmount` so discounts never exceed the item's price.

---

## 3. Edge Cases Handled
- **BOGO Quantity Edge Case (e.g. Qty 5):** `freeQty = Math.floor(quantity / (buyQty + getQty)) * getQty`. For Buy-1-Get-1 with `quantity = 5`, `Math.floor(5 / 2) = 2` units are discounted 100%, while 3 units remain full price.
- **Empty Cart:** Immediately returns `{ operations: [] }` without running rule evaluation or AI calls.
- **AI Failure / Missing Key / Timeout:** `aiExplainer.server.js` enforces a 2.5s `AbortController` timeout and wraps the Anthropic call in `try/catch`, returning HTTP `200` with a deterministic fallback string (e.g., `"You saved USD 15.00 with BOGO Summer Tees."`).

---

## 4. Unit Test Results Table (12 Scenarios)

Run tests with:
```bash
cd extensions/smart-cart-rules && npx vitest run tests/ruleEngine.test.js
```

| # | Scenario | Input Summary | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Empty Cart | 0 cart lines, 1 active BOGO rule | `operations: []` | Pass |
| 2 | Inactive Rule | `active: false`, 2 eligible `tee` items | `operations: []` | Pass |
| 3 | Date Range | `today: 2026-12-16` with expired (`2026-11-*`) & future (`2026-12-25..31`) rules | `operations: []` | Pass |
| 4 | BOGO Standard (Qty 2) | 2 `tee` items @ \$25 | 1 unit discounted 100% | Pass |
| 5 | BOGO Edge Case (Qty 5) | 5 `tee` items @ \$20 | 2 units discounted 100%, 3 full price | Pass |
| 6 | BOGO Qty 1 | 1 `tee` item | `operations: []` | Pass |
| 7 | Tiered Gift | `min_cart_value: 50`; tested at \$40 and \$65 | \$40 → none; \$65 → 1 gift unit 100% off | Pass |
| 8 | Bundle Discount | Requires `bundle-a` + `bundle-b`; tested partial vs complete | Partial → none; Complete → 15% off both lines | Pass |
| 9 | Exclusions | Cart has gift card, sale item (`compareAt > price`), `clearance` item, regular item | Only regular item receives 20% off | Pass |
| 10 | Priority Conflict | Priority 1 (`exclusive`, 25% off) vs Priority 2 (`stackable`, 10% off) | Only Priority 1 (25% off) applies | Pass |
| 11 | Stackable Rules | Priority 1 (`stackable`, 10% off) + Priority 2 (`stackable`, \$5 off) | Both discounts apply to the line | Pass |
| 12 | Fixed Cap | \$100 fixed discount on \$18 item | Capped at `18.00` (never negative) | Pass |
