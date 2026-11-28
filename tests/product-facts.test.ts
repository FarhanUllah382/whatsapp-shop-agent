import assert from 'node:assert/strict';
import { test } from 'node:test';

// Live test on 27 Nov 2026 (Fix 4, docs/LIVE_TEST_FIX_PLAN.md): with no
// approved catalog, the AI still invented product facts it had no source
// for: "ladies ke liye kurta available hai" (shop sells no women's
// clothing), "running shoes local ya unbranded hain" (own label "Ahmed's"),
// and "Large" for a jacket over a sweater (catalog: jackets run 2 inches
// looser, so Medium is correct). None of these come from check_stock's
// schema (price/size/color/stock only) or are safe to guess.

import {
  checkProductFactReply,
  emptyProductFactGrounding,
  type ProductFactGrounding,
} from '../src/business-grounding';
import { db } from '../src/db';
import { makeSendMessageTool } from '../src/agent/send-guards';
import { PACING_DEFAULTS } from '../src/guardrails/pacing/defaults';

function grounding(catalogText: string, sizes: string[] = []): ProductFactGrounding {
  return { catalogText, sizes: new Set(sizes) };
}

function openPacingWindow(): () => void {
  const original = { start: PACING_DEFAULTS.windowStartHour, end: PACING_DEFAULTS.windowEndHour };
  PACING_DEFAULTS.windowStartHour = 0;
  PACING_DEFAULTS.windowEndHour = 24;
  return () => {
    PACING_DEFAULTS.windowStartHour = original.start;
    PACING_DEFAULTS.windowEndHour = original.end;
  };
}

test('the three exact live-test invented facts are blocked when nothing this turn grounds them', () => {
  const empty = emptyProductFactGrounding();
  const liveReplies = [
    'ladies ke liye kurta available hai',
    'Running shoes local ya unbranded hain.',
    'Aapko Large size le lena chahiye.',
  ];
  for (const body of liveReplies) {
    const result = checkProductFactReply(body, empty);
    assert.equal(result.ok, false, body);
  }
});

test('a gender-suitability claim is allowed only when this turn\'s search_catalog result mentions gender', () => {
  const blocked = checkProductFactReply('Ladies ke liye kurta available hai.', emptyProductFactGrounding());
  assert.equal(blocked.ok, false);

  const allowed = checkProductFactReply(
    'Ladies ke liye kurta available hai.',
    grounding('Store Overview We sell men\'s everyday wear. We do not sell women\'s clothing.'),
  );
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
});

test('a brand claim is allowed only when this turn\'s search_catalog result mentions brand/label', () => {
  const blocked = checkProductFactReply('Running shoes unbranded hain.', emptyProductFactGrounding());
  assert.equal(blocked.ok, false);

  const allowed = checkProductFactReply(
    'Yeh humara apna label hai, Ahmed\'s.',
    grounding('We sell our own label, "Ahmed\'s". These are not copies of international brands.'),
  );
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
});

test('a fabric claim is allowed only when this turn\'s search_catalog result contains that exact fabric word', () => {
  const blocked = checkProductFactReply('Yeh trouser pure cotton ka hai.', emptyProductFactGrounding());
  assert.equal(blocked.ok, false);

  const allowed = checkProductFactReply(
    'Yeh trouser cotton twill ka hai.',
    grounding('Trousers Fabric: 98% cotton twill with 2% stretch for comfort.'),
  );
  assert.equal(allowed.ok, true, JSON.stringify(allowed));

  // A fabric word the grounded text does NOT contain is still blocked, even
  // though some other fabric fact was grounded this turn.
  const wrongFabric = checkProductFactReply(
    'Yeh trouser silk ka hai.',
    grounding('Trousers Fabric: 98% cotton twill with 2% stretch for comfort.'),
  );
  assert.equal(wrongFabric.ok, false);
});

test('a size recommendation is allowed only when check_stock or search_catalog grounds that size', () => {
  const blocked = checkProductFactReply('Aapke liye Large size sahi rahega, le lein.', emptyProductFactGrounding());
  assert.equal(blocked.ok, false);

  const groundedByStock = checkProductFactReply(
    'Aapke liye Medium size sahi rahega, le lein.',
    grounding('', ['medium']),
  );
  assert.equal(groundedByStock.ok, true, JSON.stringify(groundedByStock));

  const groundedByCatalog = checkProductFactReply(
    'Jacket mein Medium le lein, kyunke jackets 2 inch looser cut hote hain.',
    grounding('Size Guide: jackets are cut 2 inches looser in the chest than the table, so they fit over a sweater. Medium.'),
  );
  assert.equal(groundedByCatalog.ok, true, JSON.stringify(groundedByCatalog));
});

test('ordinary replies that state no gender/brand/fabric/size-recommendation fact are never touched', () => {
  const ordinary = [
    'Black hoodie Rs 800 mein available hai.',
    'Aapka order 3 se 5 din mein deliver ho jaye ga.',
    'Running Shoes size 42 mein in stock hain.',
    'Medium size available hai, Rs 2500.',
  ];
  for (const body of ordinary) {
    assert.deepEqual(checkProductFactReply(body, emptyProductFactGrounding()), { ok: true }, body);
  }
});

test('the real send_message guard chain blocks an ungrounded product-fact reply with check id "product_fact"', async () => {
  const restorePacing = openPacingWindow();
  try {
    const customerId = Number(
      db.prepare('insert into customers (phone) values (?)').run(`product-facts-${Date.now()}`).lastInsertRowid,
    );
    db.prepare("update customers set disclosure_sent_at = datetime('now') where id = ?").run(customerId);
    const tool = makeSendMessageTool(
      async () => ({ providerMessageId: 'p-1' }),
      `product-facts-turn-${customerId}`,
      { skipSpinning: true },
    );
    const result = await tool.execute(
      { body: 'Running shoes local ya unbranded hain.' },
      { customerId },
    ) as { ok?: boolean; check?: string; error?: string };
    assert.equal(result.ok, false);
    assert.equal(result.check, 'product_fact', JSON.stringify(result));
  } finally {
    restorePacing();
  }
});
