import { multiplyMinor } from './money';
import { paymentMethodLabel, type PaymentMethod } from './payment-instructions';

// FIX5 (live 2026-11-27): message 1965 ("2 Basic T-Shirt medium black
// chahiye...") — the turn wrongly called search_catalog (configuration_error
// that night) and handed off instead of using check_stock/prepare_order.
// Later, "confirm order" got no prepared draft (prepare_order never ran) —
// confirm_order correctly said so — but the AI told the customer "woh items
// stock mein nahi thien" (stock was 25). The AI invented a stock reason
// unrelated to the tool's own error. These fixed texts are the only safe
// generic reply when an order tool fails for a reason that is NOT a real
// stock shortage.
// Deliberately avoids the words "order" and "booked/confirmed" together:
// checkOrderConfirmationReply (send-guards.ts) vetoes that combination
// regardless of negation (a known conservative limitation, not weakened
// here — this text is worded to never need that exemption).
export const ORDER_TECHNICAL_ERROR_MESSAGE =
  'There was a technical problem just now — nothing has been booked. Please try again.';
export const ORDER_TECHNICAL_ERROR_MESSAGE_ROMAN_URDU =
  'Abhi technical masla aa gaya — kuch bhi book nahi hua. Meherbani karke dobara koshish karein.';

// The real wording checkDraftStock (tools/order-validation.ts) returns on an
// actual shortage — the ONLY case where a stock-denial reply is grounded.
const REAL_STOCK_SHORTAGE_ERROR = /cannot currently be fulfilled|no longer available/i;

const STOCK_DENIAL_CLAIM =
  /\bout\s*of\s*stock\b|\bnot\s+in\s+stock\b|\bno\s+stock\b|\bstock\s*(?:mein|me)?\s*(?:nahi|khatam)\b|\bavailable\s+nahi\b|\bnahi\s+available\b/i;

/**
 * Blocks a reply that blames an order tool's failure on stock/availability
 * unless an order tool (prepare_order/confirm_order) actually reported a real
 * shortage this turn. Only engages when an order tool failed this turn at
 * all — ordinary check_stock-grounded availability chat is untouched.
 */
export function checkOrderErrorStockClaimReply(
  body: string,
  orderToolErrorsThisTurn: readonly string[],
): { ok: true } | { ok: false; error: string } {
  if (orderToolErrorsThisTurn.length === 0) return { ok: true };
  if (!STOCK_DENIAL_CLAIM.test(body)) return { ok: true };
  const realShortage = orderToolErrorsThisTurn.some((error) => REAL_STOCK_SHORTAGE_ERROR.test(error));
  if (realShortage) return { ok: true };
  return {
    ok: false,
    error:
      "An order tool failed this turn for a reason unrelated to stock — do not claim the items are out of " +
      `stock or unavailable. Use the fixed text: "${ORDER_TECHNICAL_ERROR_MESSAGE}" (or its Roman Urdu ` +
      'equivalent), or relay the tool\'s own error faithfully.',
  };
}

export interface DeterministicOrderSummaryItem {
  name: string;
  size: string | null;
  color: string | null;
  qty: number;
  unitPriceMinor: number;
}

export interface DeterministicOrderSummaryInput {
  items: DeterministicOrderSummaryItem[];
  subtotalMinor: number;
  deliveryMinor: number;
  recipientName: string;
  maskedContactPhone: string;
  deliveryAddress: string;
  city: string;
  postalCode: string | null;
  deliveryInstructions: string | null;
  paymentMethod: PaymentMethod;
}

function singleLine(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function formatPkrMinor(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Order summary money must be a non-negative safe integer number of paisas.');
  }
  const rupees = Math.floor(value / 100).toLocaleString('en-PK');
  const paisas = value % 100;
  return `Rs ${rupees}${paisas === 0 ? '' : `.${String(paisas).padStart(2, '0')}`}`;
}

/** Customer-visible order review text built only from validated server/database fields. */
export function buildDeterministicOrderSummary(input: DeterministicOrderSummaryInput): string {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('An order summary requires at least one server-priced item.');
  }
  const itemLines = input.items.map((item, index) => {
    const variant = [item.color, item.size, item.name]
      .filter((value): value is string => Boolean(value?.trim()))
      .map(singleLine)
      .join(' / ');
    const lineTotal = multiplyMinor(item.unitPriceMinor, item.qty);
    return `${index + 1}. ${variant} — Qty ${item.qty} × ${formatPkrMinor(item.unitPriceMinor)} = ${formatPkrMinor(lineTotal)}`;
  });
  const totalMinor = input.subtotalMinor + input.deliveryMinor;
  if (!Number.isSafeInteger(totalMinor)) throw new Error('Order summary total exceeds the safe integer range.');

  const lines = [
    'ORDER SUMMARY — NOT BOOKED YET',
    '',
    ...itemLines,
    '',
    `Subtotal: ${formatPkrMinor(input.subtotalMinor)}`,
    `Delivery: ${input.deliveryMinor === 0 ? 'Free' : formatPkrMinor(input.deliveryMinor)}`,
    `Total: ${formatPkrMinor(totalMinor)}`,
    '',
    `Recipient: ${singleLine(input.recipientName)}`,
    `Contact: ${singleLine(input.maskedContactPhone)}`,
    `Address: ${singleLine(input.deliveryAddress)}`,
    `City: ${singleLine(input.city)}`,
    input.postalCode ? `Postal code: ${singleLine(input.postalCode)}` : null,
    input.deliveryInstructions
      ? `Delivery instructions: ${singleLine(input.deliveryInstructions)}`
      : null,
    `Payment method: ${paymentMethodLabel(input.paymentMethod)}`,
    '',
    'Please check every detail. To book this exact order, reply: confirm order',
    'A simple yes/okay will not confirm it.',
  ];
  return lines.filter((line): line is string => line !== null).join('\n');
}

// Summary-shaped text only (FIX2, live 2026-11-02): an amount plus the word
// "order" is NOT a summary — "cheapest item is Black Hoodie Rs 800 … order?"
// was vetoed three times and the customer got the fallback. A reply is
// treated as an order summary when it names one ("order summary"), when it
// carries an amount plus at least three summary fields, or when it carries an
// amount and asks the customer to confirm/book (a mini-summary standing in
// for the server one).
export function looksLikeOrderSummary(body: string): boolean {
  const normalized = body.toLowerCase();
  const hasAmount =
    /\b(?:rs\.?|pkr|rupees?)\s*\d/i.test(body) || /\d[\d,]*(?:\.\d+)?\s*(?:rs\b|pkr\b|rupees?\b|\/-)/i.test(body);
  if (/\border\s+summary\b/.test(normalized)) return true;
  if (!hasAmount) return false;
  if (/\breply\s+["'“]?confirm\b|\bconfirm\s+(?:the\s+|this\s+|your\s+)?order\s+to\s+book\b|\bto\s+book\s+(?:it|this|the order)\b/.test(normalized)) {
    return true;
  }
  const markers = [
    /\bsubtotal\b/,
    /\btotal\b/,
    /\bpayment\s+method\b/,
    /\brecipient\b/,
    /\baddress\b/,
    /\bdelivery\b/,
    /\bqty\b|\bquantity\b/,
  ].filter((pattern) => pattern.test(normalized)).length;
  return markers >= 3;
}

/** Reject AI-written/reworded summaries while a server draft is awaiting confirmation. */
export function checkDeterministicOrderSummaryReply(
  body: string,
  hasPendingDraft: boolean,
  authorizedServerBody?: string,
): { ok: true } | { ok: false; error: string } {
  if (!hasPendingDraft || !looksLikeOrderSummary(body)) return { ok: true };
  if (authorizedServerBody !== undefined && body === authorizedServerBody) return { ok: true };
  return {
    ok: false,
    error:
      'A pending order summary may only be sent from the server-generated draft. ' +
      'Do not write, calculate, shorten, translate, or reformat the summary in send_message.',
  };
}
