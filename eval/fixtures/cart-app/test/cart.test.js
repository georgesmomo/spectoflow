'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { total } = require('../lib/cart');

test('an empty cart costs nothing', () => {
  assert.strictEqual(total([]), 0);
});

test('one item', () => {
  assert.strictEqual(total([{ sku: 'a', price: 10, qty: 1 }]), 10);
});

test('the total multiplies the price by the quantity', () => {
  assert.strictEqual(total([{ sku: 'a', price: 10, qty: 2 }, { sku: 'b', price: 5, qty: 1 }]), 25);
});

test('SAVE10 takes 10% off the whole cart', () => {
  assert.strictEqual(total([{ sku: 'a', price: 10, qty: 2 }], 'SAVE10'), 18);
});

test('amounts are rounded to the cent', () => {
  assert.strictEqual(total([{ sku: 'a', price: 0.1, qty: 3 }]), 0.3);
});

test('an unknown code gives no discount', () => {
  assert.strictEqual(total([{ sku: 'a', price: 10, qty: 1 }], 'NOPE'), 10);
});
