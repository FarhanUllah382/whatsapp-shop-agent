import assert from 'node:assert/strict';
import { test } from 'node:test';

import { db } from '../src/db';
import { checkStock } from '../src/tools';

// Live test on 27 Nov 2026 (Fix 3, docs/LIVE_TEST_FIX_PLAN.md):
// 1. The name filter was one `LIKE '%<whole phrase>%'` — "chino pants" never
//    matched "Chino Trouser", and Roman Urdu/Urdu words like "joota" matched
//    nothing because they never appear in any English product name.
// 2. When the size/colour filter emptied the result, the tool returned the
//    same flat found:false as "this product doesn't exist at all", and the
//    AI told customers "we don't sell running shoes" when it actually just
//    didn't have their size.

function uniqueSku(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function insertProduct(row: {
  name: string;
  category: string;
  size: string;
  color: string;
  priceRupees: number;
  stock: number;
  aliases?: string[];
}): void {
  db.prepare(`
    insert into products (sku, name, category, size, color, price_minor, stock, active, aliases_json)
    values (?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    uniqueSku(row.category.toUpperCase()),
    row.name,
    row.category,
    row.size,
    row.color,
    row.priceRupees * 100,
    row.stock,
    JSON.stringify(row.aliases ?? []),
  );
}

test('a multi-word customer phrase matches a product by any word, not only the whole phrase', () => {
  db.exec('begin');
  try {
    insertProduct({ name: 'Chino Trouser', category: 'trouser', size: 'extra large', color: 'khaki', priceRupees: 3500, stock: 6 });
    const result = checkStock.execute(
      { name: 'chino pants', size: 'XL', requested_qty: 2 },
      { customerId: 1 },
    ) as any;
    assert.equal(result.ok, true);
    assert.equal(result.found, true, JSON.stringify(result));
    assert.equal(result.products.some((p: any) => p.name === 'Chino Trouser'), true);
    assert.equal(result.products[0].can_fulfill_requested_qty, true);
  } finally {
    db.exec('rollback');
  }
});

test('Roman Urdu/Urdu words resolve to their English catalog terms via the alias table', () => {
  db.exec('begin');
  try {
    insertProduct({ name: 'Running Shoes', category: 'shoes', size: '42', color: 'black', priceRupees: 4500, stock: 5 });
    insertProduct({ name: 'Comfort Sandals', category: 'sandals', size: '42', color: 'brown', priceRupees: 2000, stock: 5 });

    const joota = checkStock.execute({ name: 'joota' }, { customerId: 1 }) as any;
    assert.equal(joota.found, true, JSON.stringify(joota));
    assert.equal(joota.products.length >= 2, true);
    // Cheapest first: Comfort Sandals (2000) before Running Shoes (4500).
    assert.equal(joota.products[0].name, 'Comfort Sandals');

    const jutti = checkStock.execute({ name: 'jutti' }, { customerId: 1 }) as any;
    assert.equal(jutti.found, true, JSON.stringify(jutti));

    const chappal = checkStock.execute({ name: 'chappal' }, { customerId: 1 }) as any;
    assert.equal(chappal.found, true, JSON.stringify(chappal));
  } finally {
    db.exec('rollback');
  }
});

test('"pant/pants" also searches jeans, and "kameez" also searches shirt', () => {
  db.exec('begin');
  try {
    insertProduct({ name: 'Classic Jeans', category: 'jeans', size: 'medium', color: 'blue', priceRupees: 3800, stock: 4 });
    insertProduct({ name: 'Casual Shirt', category: 'shirt', size: 'medium', color: 'white', priceRupees: 2200, stock: 4 });

    const pants = checkStock.execute({ name: 'pants', size: 'M' }, { customerId: 1 }) as any;
    assert.equal(pants.found, true, JSON.stringify(pants));
    assert.equal(pants.products.some((p: any) => p.name === 'Classic Jeans'), true);

    const kameez = checkStock.execute({ name: 'kameez', size: 'M' }, { customerId: 1 }) as any;
    assert.equal(kameez.found, true, JSON.stringify(kameez));
    assert.equal(kameez.products.some((p: any) => p.name === 'Casual Shirt'), true);
  } finally {
    db.exec('rollback');
  }
});

test('a real size mismatch reports the product exists and lists real variants, instead of "not found"', () => {
  db.exec('begin');
  try {
    for (const size of ['40', '41', '42', '43']) {
      insertProduct({ name: 'Running Shoes', category: 'shoes', size, color: 'black', priceRupees: 4500, stock: 3 });
    }
    const result = checkStock.execute(
      { name: 'running shoes', size: '44' },
      { customerId: 1 },
    ) as any;
    assert.equal(result.found, false);
    assert.equal(result.product_exists, true, JSON.stringify(result));
    assert.equal(result.available_variants.length, 4);
    for (const variant of result.available_variants) {
      assert.deepEqual(Object.keys(variant).sort(), ['availability', 'color', 'price', 'size']);
      assert.equal(Object.hasOwn(variant, 'stock'), false);
    }
    assert.match(result.instruction, /not available/i);
    assert.match(result.instruction, /real size|offer/i);
  } finally {
    db.exec('rollback');
  }
});

test('a genuinely unknown item (no word or alias match at all) still reports the honest not-found message', () => {
  const result = checkStock.execute(
    { name: `totally-unknown-item-${Date.now()}` },
    { customerId: 1 },
  ) as any;
  assert.equal(result.found, false);
  assert.equal(result.product_exists, undefined);
  assert.equal(result.scope, 'current_active_catalog');
  assert.match(result.instruction, /do not claim Ahmed never sells/i);
});
