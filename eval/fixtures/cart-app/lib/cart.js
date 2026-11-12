'use strict';
// Cart total. items: [{ sku, price, qty }]; code: an optional discount code.
const DISCOUNTS = { SAVE10: 0.10 };

function total(items, code) {
  const subtotal = items.reduce((sum, item) => sum + item.price, 0);
  const rate = DISCOUNTS[code] || 0;
  return Math.round(subtotal * (1 - rate) * 100) / 100;
}

module.exports = { total };
