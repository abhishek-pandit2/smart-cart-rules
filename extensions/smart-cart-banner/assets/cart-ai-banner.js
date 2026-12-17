(function () {
  const root = document.getElementById('smart-cart-ai-root');
  if (!root) return;

  const proxyUrl = root.dataset.proxyUrl || '/apps/smart-rules/explain';
  const currency = root.dataset.currency || 'USD';
  let lastSignature = '';

  function buildClientFallback(appliedRules, totalSavings) {
    if (!appliedRules.length) return '';
    if (totalSavings > 0) {
      return `You saved ${currency} ${totalSavings.toFixed(2)} with: ${appliedRules.join(', ')}.`;
    }
    return `Applied cart offer: ${appliedRules.join(', ')}.`;
  }

  function renderBanner(text) {
    const existing = document.querySelector('.smart-cart-ai-banner');
    if (!text) {
      if (existing) existing.remove();
      return;
    }

    const container =
      document.querySelector('cart-drawer .drawer__inner') ||
      document.querySelector('#CartDrawer .drawer__inner') ||
      document.querySelector('.cart__items') ||
      document.querySelector('form[action="/cart"]');

    if (!container) return;

    const banner = existing || document.createElement('div');
    banner.className = 'smart-cart-ai-banner';
    banner.setAttribute('role', 'status');
    banner.innerHTML = `<span class="smart-cart-ai-banner__icon">✨</span><p class="smart-cart-ai-banner__text"></p>`;
    banner.querySelector('.smart-cart-ai-banner__text').textContent = text;

    if (!existing) {
      container.prepend(banner);
    }
  }

  async function refreshExplanation() {
    try {
      const cartRes = await fetch('/cart.js', { headers: { Accept: 'application/json' } });
      if (!cartRes.ok) return;
      const cart = await cartRes.json();

      const appliedSet = new Set();
      let totalSavings = 0;

      for (const app of cart.cart_level_discount_applications || []) {
        if (app.title) appliedSet.add(app.title);
        totalSavings += Number(app.total_allocated_amount || 0) / 100;
      }
      for (const item of cart.items || []) {
        for (const alloc of item.line_level_discount_allocations || []) {
          const title = alloc.discount_application?.title;
          if (title) appliedSet.add(title);
          totalSavings += Number(alloc.amount || 0) / 100;
        }
      }

      const appliedRules = Array.from(appliedSet);
      if (!appliedRules.length) {
        lastSignature = '';
        renderBanner('');
        return;
      }

      const signature = JSON.stringify({
        appliedRules,
        totalSavings: totalSavings.toFixed(2),
        count: cart.item_count,
      });
      if (signature === lastSignature) return;
      lastSignature = signature;

      const payload = {
        currency: cart.currency || currency,
        totalSavings: Number(totalSavings.toFixed(2)),
        appliedRules,
        cartLines: (cart.items || []).map((i) => ({
          title: i.product_title,
          quantity: i.quantity,
          discount: Number(i.total_discount || 0) / 100,
        })),
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);

      try {
        const aiRes = await fetch(proxyUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (aiRes.ok) {
          const data = await aiRes.json();
          renderBanner(data.explanation || buildClientFallback(appliedRules, totalSavings));
          return;
        }
      } catch {
        clearTimeout(timer);
      }

      renderBanner(buildClientFallback(appliedRules, totalSavings));
    } catch {
      // Never break the cart
    }
  }

  // Intercept cart fetch requests so drawer updates refresh the explanation automatically
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    const req = origFetch.apply(this, args);
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
    if (url.includes('/cart/add') || url.includes('/cart/change') || url.includes('/cart/update')) {
      req.then(() => setTimeout(refreshExplanation, 300)).catch(() => {});
    }
    return req;
  };

  document.addEventListener('DOMContentLoaded', refreshExplanation);
})();
