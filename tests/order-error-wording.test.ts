import assert from 'node:assert/strict';
import { test } from 'node:test';

// Live test on 27 Nov 2026 (Fix 5, docs/LIVE_TEST_FIX_PLAN.md): message 1965
// ("2 Basic T-Shirt medium black chahiye...") wrongly called search_catalog
// (configuration_error) and handed off instead of using check_stock/
// prepare_order. Later "confirm order" had no prepared draft — confirm_order
// correctly said so — but the AI told the customer "woh items stock mein
// nahi thien" (stock was 25): an invented reason unrelated to the real error.

import { checkOrderErrorStockClaimReply, ORDER_TECHNICAL_ERROR_MESSAGE } from '../src/order-summary';
import { db } from '../src/db';
import { makeSendMessageTool } from '../src/agent/send-guards';
import { PACING_DEFAULTS } from '../src/guardrails/pacing/defaults';

function openPacingWindow(): () => void {
  const original = { start: PACING_DEFAULTS.windowStartHour, end: PACING_DEFAULTS.windowEndHour };
  PACING_DEFAULTS.windowStartHour = 0;
  PACING_DEFAULTS.windowEndHour = 24;
  return () => {
    PACING_DEFAULTS.windowStartHour = original.start;
    PACING_DEFAULTS.windowEndHour = original.end;
  };
}

test('a stock-denial claim is blocked when an order tool failed this turn for an unrelated reason', () => {
  const result = checkOrderErrorStockClaimReply(
    'Maazrat, woh items stock mein nahi thien.',
    ['There is no prepared order waiting for this customer to confirm.'],
  );
  assert.equal(result.ok, false);
});

test('the exact live-test reply is blocked under the exact live-test tool error', () => {
  const result = checkOrderErrorStockClaimReply(
    'woh items stock mein nahi thien',
    ['There is no prepared order waiting for this customer to confirm.'],
  );
  assert.equal(result.ok, false);
});

test('a stock-denial claim is allowed when an order tool actually reported a real shortage this turn', () => {
  const result = checkOrderErrorStockClaimReply(
    'Maazrat, requested quantity ke liye stock mein nahi hai.',
    ['The requested quantity (2) cannot currently be fulfilled for black medium Basic T-Shirt.'],
  );
  assert.equal(result.ok, true, JSON.stringify(result));
});

test('a reply naming a product as "no longer available" is also grounded by that real error', () => {
  const result = checkOrderErrorStockClaimReply(
    'Yeh item ab available nahi hai.',
    ['Product 42 is no longer available.'],
  );
  assert.equal(result.ok, true, JSON.stringify(result));
});

test('the guard never engages when no order tool failed this turn', () => {
  // Ordinary check_stock-grounded availability chat must stay untouched —
  // this guard is scoped to an actual order-tool failure this turn.
  const result = checkOrderErrorStockClaimReply('Running shoes abhi out of stock hain.', []);
  assert.equal(result.ok, true);
});

test('a reply that does not claim a stock problem is never blocked, whatever the real tool error was', () => {
  const result = checkOrderErrorStockClaimReply(
    'Kaunsa payment method istemal karna chahen ge — COD ya JazzCash?',
    ['The customer mentioned more than one payment method. Ask them to choose exactly one method in a new message; do not choose for them.'],
  );
  assert.equal(result.ok, true);
});

test('the fixed technical-problem text itself always passes the guard', () => {
  const result = checkOrderErrorStockClaimReply(
    ORDER_TECHNICAL_ERROR_MESSAGE,
    ['There is no prepared order waiting for this customer to confirm.'],
  );
  assert.equal(result.ok, true);
});

test('the real send_message guard chain blocks the exact live-test reply with check id "order_error_stock_claim"', async () => {
  const restorePacing = openPacingWindow();
  try {
    const customerId = Number(
      db.prepare('insert into customers (phone) values (?)').run(`order-error-${Date.now()}`).lastInsertRowid,
    );
    db.prepare("update customers set disclosure_sent_at = datetime('now') where id = ?").run(customerId);
    const idempotencyKey = `order-error-event-${customerId}`;
    const tool = makeSendMessageTool(
      async () => ({ providerMessageId: 'p-1' }),
      `order-error-turn-${customerId}`,
      {
        skipSpinning: true,
        orderToolErrorsThisTurn: ['There is no prepared order waiting for this customer to confirm.'],
      },
    );
    const result = await tool.execute(
      { body: 'Maazrat, woh items stock mein nahi thien.' },
      { customerId, idempotencyKey },
    ) as { ok?: boolean; check?: string; error?: string };
    assert.equal(result.ok, false);
    assert.equal(result.check, 'order_error_stock_claim', JSON.stringify(result));

    // The fixed technical-problem text itself must sail through unblocked.
    const retry = await tool.execute(
      { body: ORDER_TECHNICAL_ERROR_MESSAGE },
      { customerId, idempotencyKey },
    ) as { ok?: boolean; error?: string };
    assert.equal(retry.ok, true, retry.error);
  } finally {
    restorePacing();
  }
});
