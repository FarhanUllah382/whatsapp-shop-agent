const INTERNAL_PRODUCT_MARKER =
  /\b(?:temporary|delete\s+after|placeholder|dummy|sample\s+only|do\s+not\s+(?:sell|show|use)|internal\s+only)\b/i;

const SUPPORT_INTENT =
  /\b(?:refund|return|exchange|payment|paid|receipt|screenshot|complaint|damaged|wrong\s+item|cancel|cancellation|tracking|track\s+(?:my|the)|order\s+status|late\s+delivery|missing\s+order)\b/i;

const UNSOLICITED_SALES_PUSH =
  /\b(?:would\s+you\s+like\s+to\s+(?:buy|order|add)|do\s+you\s+want\s+to\s+(?:buy|order|add)|also\s+(?:buy|order|try|check\s+out)|interested\s+in\s+(?:buying|ordering)|(?:buy|order)\s+(?:our|a|another)\s+\w+)\b/i;

export function customerSafeProductRecord(input: {
  name: unknown;
  sku?: unknown;
  category?: unknown;
}): { ok: true } | { ok: false; error: string } {
  const values = [input.name, input.sku, input.category]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean);
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    return { ok: false, error: 'Product name is missing.' };
  }
  if (values.some((value) => INTERNAL_PRODUCT_MARKER.test(value))) {
    return { ok: false, error: 'Product record contains an internal or placeholder label.' };
  }
  return { ok: true };
}

export function normalizeRequiredFeatures(value: unknown): string[] | { error: string } {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 8) {
    return { error: 'required_features must be a list of at most 8 short feature names.' };
  }
  const normalized: string[] = [];
  for (const feature of value) {
    if (typeof feature !== 'string') {
      return { error: 'Every required feature must be plain text.' };
    }
    const clean = feature.trim().replace(/\s+/g, ' ');
    if (clean.length < 2 || clean.length > 60) {
      return { error: 'Every required feature must contain 2-60 characters.' };
    }
    if (!normalized.some((existing) => existing.toLowerCase() === clean.toLowerCase())) {
      normalized.push(clean);
    }
  }
  return normalized;
}

// FIX4 (live 2026-11-27, no catalog on hand): with search_catalog failing
// closed, the AI still said "ladies ke liye kurta available hai" (shop sells
// no women's clothing), "running shoes local ya unbranded hain" (own label
// "Ahmed's"), and recommended "Large" for a jacket over a sweater (catalog:
// jackets run 2 inches looser, so Medium is correct). None of those facts —
// gender suitability, brand, fabric, or a size recommendation — exist in
// check_stock's schema (price/size/color/stock only) or are safe to guess;
// they must come from this turn's own search_catalog/check_stock result.
export interface ProductFactGrounding {
  /** Lowercased concatenation of every search_catalog found:true result's title+content this turn. */
  catalogText: string;
  /** Normalized size strings (e.g. "medium", "42") actually returned by a check_stock result this turn. */
  sizes: ReadonlySet<string>;
}

export function emptyProductFactGrounding(): ProductFactGrounding {
  return { catalogText: '', sizes: new Set() };
}

const GENDER_AVAILABILITY_CLAIM = new RegExp(
  String.raw`\b(ladies|women'?s|mens|men'?s)\b[^.!?\n]{0,40}\b(available|hai|milta|milti|sell|bechte|rakhte)\b|` +
    String.raw`\b(available|hai|milta|milti|sell|bechte|rakhte)\b[^.!?\n]{0,40}\b(ladies|women'?s|mens|men'?s)\b`,
  'i',
);
const GENDER_GROUNDED = /\bwomen|\bladies\b|\bmen\b|\bmens\b/i;

const BRAND_CLAIM =
  /\b(un)?branded\b|\blocal\s+brand(ed)?\b|\bno\s+brand\b|\bduplicate\b|\bfake\s+brand\b|\bapna\s+brand\b|\bkoi\s+brand\s+nahi\b|\bown\s+label\b|\binternational\s+brands?\b/i;
const BRAND_GROUNDED = /\bbrand|\blabel\b/i;

const FABRIC_WORDS = [
  'cotton', 'polyester', 'linen', 'wool', 'leather', 'denim', 'lycra', 'viscose',
  'silk', 'lawn', 'fleece', 'mesh', 'twill', 'nylon', 'spandex', 'jersey', 'khaddar',
];
const FABRIC_CLAIM = new RegExp(`\\b(${FABRIC_WORDS.join('|')})\\b`, 'i');

const SIZE_WORD = /\b(small|medium|large|extra\s+large|xl)\b/i;
const SIZE_RECOMMENDATION_CLAIM = new RegExp(
  String.raw`\b(small|medium|large|extra\s+large|xl)\b[^.!?\n]{0,30}\b(le\s*lein|lijiye|chahiye|size\s+hoga|recommend|opt\s+for|go\s+with|pehn(?:ein|o)?)\b|` +
    String.raw`\b(le\s*lein|lijiye|chahiye|recommend|opt\s+for|go\s+with)\b[^.!?\n]{0,30}\b(small|medium|large|extra\s+large|xl)\b`,
  'i',
);

/**
 * Blocks a reply that states a product fact — gender suitability, brand,
 * fabric, or a size recommendation — not actually present in this turn's own
 * search_catalog/check_stock result. These never come from the model's own
 * training knowledge: say it is not known instead of guessing.
 */
export function checkProductFactReply(
  body: string,
  facts: ProductFactGrounding,
): { ok: true } | { ok: false; error: string } {
  const catalogText = facts.catalogText.toLowerCase();

  if (GENDER_AVAILABILITY_CLAIM.test(body) && !GENDER_GROUNDED.test(catalogText)) {
    return {
      ok: false,
      error:
        "Do not state gender suitability (men's/women's) unless this turn's search_catalog result says " +
        'so. Call search_catalog, or say it is not known.',
    };
  }
  if (BRAND_CLAIM.test(body) && !BRAND_GROUNDED.test(catalogText)) {
    return {
      ok: false,
      error:
        "Do not state a brand/origin claim (branded, local, duplicate, own label, ...) unless this " +
        "turn's search_catalog result says so. Call search_catalog, or say it is not known.",
    };
  }
  const fabricMatch = FABRIC_CLAIM.exec(body);
  if (fabricMatch && !catalogText.includes(fabricMatch[1].toLowerCase())) {
    return {
      ok: false,
      error:
        `Do not state a fabric claim ("${fabricMatch[1]}") unless this turn's search_catalog result ` +
        'contains it. Call search_catalog, or say it is not known.',
    };
  }
  if (SIZE_RECOMMENDATION_CLAIM.test(body)) {
    const sizeMatch = SIZE_WORD.exec(body);
    const sizeWord = sizeMatch ? sizeMatch[1].toLowerCase().replace(/\s+/g, ' ') : '';
    const normalizedSize = sizeWord === 'xl' ? 'extra large' : sizeWord;
    const grounded =
      facts.sizes.has(normalizedSize) || catalogText.includes(normalizedSize) || catalogText.includes(sizeWord);
    if (!grounded) {
      return {
        ok: false,
        error:
          "Do not recommend a specific size unless this turn's check_stock or search_catalog result " +
          'supports it (fit/size-guide advice included). Call the right tool, or say it is not known.',
      };
    }
  }
  return { ok: true };
}

export function checkSupportUpsellReply(
  inboundText: string | undefined,
  outboundBody: string,
): { ok: true } | { ok: false; error: string } {
  if (!inboundText || !SUPPORT_INTENT.test(inboundText) || !UNSOLICITED_SALES_PUSH.test(outboundBody)) {
    return { ok: true };
  }
  return {
    ok: false,
    error:
      'Do not add an unrelated sales pitch during a payment, refund, complaint, cancellation, or tracking workflow. ' +
      'Resolve the customer\'s support request first.',
  };
}
