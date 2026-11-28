// Customer catalog tools: structured live-stock search (check_stock) and the
// owner-approved policy/FAQ lookup (search_catalog). Split out of tools.ts;
// tools.ts remains the public barrel that assembles baseTools.

import { findBestMatch, loadApprovedCatalogSections } from '../catalog';
import { customerSafeProductRecord, normalizeRequiredFeatures } from '../business-grounding';
import { db } from '../db';
import { normalizeSize } from '../inventory';
import { publicInventoryFields, publicStockStatus } from '../inventory-visibility';
import { minorToRupees } from '../money';
import type { ToolDef } from '../types';

// FIX3 (live 2026-11-27): Roman Urdu/Urdu footwear and clothing words that
// never appear in any English product name/alias on their own. Search-time
// synonym expansion only — this never touches the owner-authored
// aliases_json column on any product row.
const NAME_SEARCH_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  joota: ['shoes', 'sandals'],
  jootay: ['shoes', 'sandals'],
  jutti: ['shoes', 'sandals'],
  chappal: ['shoes', 'sandals'],
  pant: ['jeans'],
  pants: ['jeans'],
  kameez: ['shirt'],
};

/** The word, its naive singular, and any configured synonyms of either. */
function nameSearchTerms(word: string): string[] {
  const singular = word.replace(/s$/, '');
  const terms = new Set<string>([word, singular]);
  for (const base of [word, singular]) {
    for (const synonym of NAME_SEARCH_SYNONYMS[base] ?? []) terms.add(synonym);
  }
  return [...terms];
}

export const checkStock: ToolDef = {
  name: 'check_stock',
  description:
    'Search the current active product catalog using structured filters. Exact stock counts are private. ' +
    'Pass every requested feature that is not name/category/size/color/budget in required_features; ' +
    'the server will require owner confirmation instead of guessing.',
  input_schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'product name, e.g. "shirt"' },
      category: { type: 'string', description: 'product category, e.g. "hoodie" (optional)' },
      size: { type: 'string', description: 'e.g. "medium" (optional)' },
      color: { type: 'string', description: 'e.g. "black" (optional)' },
      max_price: { type: 'number', description: 'optional maximum customer budget in rupees' },
      requested_qty: {
        type: 'number',
        description: 'optional positive whole quantity the customer wants',
      },
      required_features: {
        type: 'array',
        items: { type: 'string' },
        description: 'features not represented by structured fields, e.g. waterproof or cotton',
      },
    },
  },
  execute: ({ name, category, size, color, max_price, requested_qty, required_features }) => {
    if ((typeof name !== 'string' || name.trim() === '') &&
        (typeof category !== 'string' || category.trim() === '')) {
      return { ok: false, error: 'Please provide a product name or category.' };
    }
    if (name !== undefined && typeof name !== 'string') return { ok: false, error: 'Product name must be plain text.' };
    if (category !== undefined && typeof category !== 'string') return { ok: false, error: 'Category must be plain text.' };
    if (size !== undefined && typeof size !== 'string') {
      return { ok: false, error: 'Size must be plain text, like "medium".' };
    }
    if (color !== undefined && typeof color !== 'string') {
      return { ok: false, error: 'Color must be plain text, like "black".' };
    }
    if (requested_qty !== undefined && (!Number.isInteger(requested_qty) || requested_qty <= 0)) {
      return { ok: false, error: 'requested_qty must be a positive whole number.' };
    }
    if (max_price !== undefined &&
        (typeof max_price !== 'number' || !Number.isFinite(max_price) || max_price < 0)) {
      return { ok: false, error: 'max_price must be a non-negative rupee amount.' };
    }
    let maxPriceMinor: number | undefined;
    if (max_price !== undefined) {
      try {
        maxPriceMinor = Math.round(max_price * 100);
        if (!Number.isSafeInteger(maxPriceMinor) || Math.abs(max_price * 100 - maxPriceMinor) > 1e-8) {
          return { ok: false, error: 'max_price may contain at most two decimal places.' };
        }
      } catch {
        return { ok: false, error: 'max_price is invalid.' };
      }
    }
    const features = normalizeRequiredFeatures(required_features);
    if (!Array.isArray(features)) return { ok: false, error: features.error };
    if (features.length > 0) {
      return {
        ok: true,
        found: false,
        needs_owner_confirmation: true,
        unsupported_attributes: features,
        instruction:
          'These attributes are not present in the approved product schema. Do not answer yes or no; notify the owner and report the real handoff state.',
      };
    }

    const escapeLike = (value: string) => value.toLowerCase().replace(/[\\%_]/g, '\\$&');
    // Base filters: name/category only — this is "does the product exist at
    // all", independent of the size/color/budget the customer also asked
    // for. FIX3: each word of a multi-word name is matched independently
    // against name, category, and aliases (any word's match counts), so
    // "chino pants" finds "Chino Trouser" and Roman Urdu/Urdu words like
    // "joota" resolve through NAME_SEARCH_SYNONYMS to "shoes"/"sandals".
    const baseFilters: string[] = ['active = 1'];
    const baseParams: unknown[] = [];
    if (typeof name === 'string' && name.trim()) {
      const words = name.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const terms = new Set<string>();
      for (const word of words) for (const term of nameSearchTerms(word)) terms.add(term);
      const patterns = [...terms].map((term) => `%${escapeLike(term)}%`);
      baseFilters.push(`(${patterns.map(() => `(
        lower(name) like ? escape '\\'
        or lower(category) like ? escape '\\'
        or exists (
          select 1 from json_each(products.aliases_json)
          where lower(cast(json_each.value as text)) like ? escape '\\'
        )
      )`).join(' or ')})`);
      for (const pattern of patterns) baseParams.push(pattern, pattern, pattern);
    }
    if (typeof category === 'string' && category.trim()) {
      const rawCategory = category.trim().toLowerCase();
      const singularCategory = rawCategory.replace(/s$/, '');
      baseFilters.push('lower(category) in (?, ?)');
      baseParams.push(rawCategory, singularCategory);
    }
    const baseSql = `select id, sku, name, category, size, color, price_minor, stock
      from products
      where ${baseFilters.join(' and ')}`;

    const filters = [...baseFilters];
    const params = [...baseParams];
    if (size) {
      filters.push('lower(size) = ?');
      params.push(normalizeSize(size));
    }
    if (color) {
      filters.push('lower(color) = ?');
      params.push(color.trim().toLowerCase());
    }
    if (maxPriceMinor !== undefined) {
      filters.push('price_minor <= ?');
      params.push(maxPriceMinor);
    }
    const sql = `select id, sku, name, category, size, color, price_minor, stock
      from products
      where ${filters.join(' and ')}
      order by price_minor, name, id limit 20`;
    type ProductRow = {
      id: number;
      sku: string | null;
      name: string;
      category: string | null;
      size: string | null;
      color: string | null;
      price_minor: number;
      stock: number;
    };
    const rows = db.prepare(sql).all(...params) as ProductRow[];
    for (const row of rows) {
      const safe = customerSafeProductRecord(row);
      if (!safe.ok) {
        return {
          ok: false,
          configuration_error: true,
          error: 'A matching product is not approved for customer display. Ask the owner to correct the catalog record.',
        };
      }
    }
    if (rows.length > 0) {
      return {
        ok: true,
        found: true,
        scope: 'current_active_catalog',
        products: rows.map(({ price_minor, stock, id, name, category, size, color }) => ({
          product_id: id,
          name,
          category,
          size,
          color,
          price: minorToRupees(price_minor, 'product price'),
          ...publicInventoryFields(stock, requested_qty),
        })),
      };
    }

    // FIX3: the full query (including size/color) found nothing, but if the
    // product itself exists under a looser name/category-only match, this is
    // a size/colour mismatch, not an absent product — report the real
    // variants instead of letting the AI conclude "Ahmed doesn't sell this".
    if (size || color) {
      const existing = db.prepare(`${baseSql} order by price_minor, name, id limit 20`).all(...baseParams) as ProductRow[];
      if (existing.length > 0) {
        for (const row of existing) {
          const safe = customerSafeProductRecord(row);
          if (!safe.ok) {
            return {
              ok: false,
              configuration_error: true,
              error: 'A matching product is not approved for customer display. Ask the owner to correct the catalog record.',
            };
          }
        }
        return {
          ok: true,
          found: false,
          product_exists: true,
          scope: 'current_active_catalog',
          available_variants: existing.map(({ price_minor, stock, size: variantSize, color: variantColor }) => ({
            size: variantSize,
            color: variantColor,
            price: minorToRupees(price_minor, 'product price'),
            availability: publicStockStatus(stock),
          })),
          instruction:
            'The requested size/colour is not available, but this product exists in other variants. Say this ' +
            'size is not available and offer the real sizes/colours listed in available_variants; do not claim ' +
            'Ahmed never sells this item.',
        };
      }
    }

    return {
      ok: true,
      found: false,
      scope: 'current_active_catalog',
      message: 'No matching product was found in the current active catalog for these filters.',
      instruction: 'Do not claim Ahmed never sells this item; report only that it was not found in the current catalog.',
    };
  },
};

export const searchCatalog: ToolDef = {
  name: 'search_catalog',
  description:
    "Search Ahmed's catalog/FAQ document for general questions — what he sells, return policy, " +
    'delivery info, etc. This does NOT check live availability or exact prices — use check_stock for ' +
    'that. If this returns found:false, do NOT guess an answer, and do NOT promise to personally ' +
    'check, confirm, or get back to the customer yourself — call notify_owner then send_handoff_status.',
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'what the customer is asking about' },
    },
    required: ['query'],
  },
  execute: ({ query }) => {
    if (typeof query !== 'string' || query.trim() === '') {
      return { ok: false, error: 'Please say what you want to look up in the catalog.' };
    }
    const approved = loadApprovedCatalogSections();
    if (!approved.ok) {
      return {
        found: false,
        configuration_error: true,
        instruction:
          'The business-policy catalog is not owner-approved or has changed since approval. Do not ' +
          'answer from memory and do not promise to personally check or follow up — call notify_owner ' +
          'then send_handoff_status.',
      };
    }
    const match = findBestMatch(approved.sections, query);
    if (!match) {
      return {
        found: false,
        instruction:
          'Nothing in the catalog answers this — do not guess, and do not promise to personally check, ' +
          'confirm, or get back to the customer. Call notify_owner then send_handoff_status so the ' +
          'customer gets the exact honest status.',
      };
    }
    return {
      found: true,
      title: match.title.slice(0, 120),
      content: match.body.slice(0, 3_000),
    };
  },
};
