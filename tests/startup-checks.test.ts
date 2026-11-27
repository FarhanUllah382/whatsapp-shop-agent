import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { catalogFingerprint } from '../src/catalog';
import { db } from '../src/db';
import { readGauge } from '../src/obs/metrics';
import { checkCatalogApprovalAtStartup } from '../src/startup-checks';

const REAL_CATALOG = fs.readFileSync(path.join(__dirname, '..', 'catalog.md'), 'utf8');
const REAL_HASH = catalogFingerprint(REAL_CATALOG);

function uniquePhone(): string {
  return `9234${String(Date.now()).slice(-8)}`;
}

async function run(): Promise<void> {
  db.exec('begin');
  try {
    // Isolate from any genuine pending catalog_mismatch alert left by a real run.
    db.prepare("update owner_alerts set status = 'sent' where kind = 'catalog_mismatch' and status = 'pending'").run();

    const priorHash = process.env.APPROVED_CATALOG_SHA256;
    const ownerPhone = uniquePhone();

    try {
      process.env.APPROVED_CATALOG_SHA256 = REAL_HASH;
      const sentWhenApproved: string[] = [];
      await checkCatalogApprovalAtStartup({
        ownerPhone,
        send: async (body) => { sentWhenApproved.push(body); },
      });
      assert.equal(sentWhenApproved.length, 0, 'no alert when the catalog is approved');
      assert.equal(readGauge('wa_catalog_approved'), 1);

      delete process.env.APPROVED_CATALOG_SHA256;
      const sentWhenMismatched: string[] = [];
      await checkCatalogApprovalAtStartup({
        ownerPhone,
        send: async (body) => { sentWhenMismatched.push(body); },
      });
      assert.equal(sentWhenMismatched.length, 1, 'exactly one alert is sent on a mismatch');
      assert.match(sentWhenMismatched[0], /catalog/i);
      assert.equal(readGauge('wa_catalog_approved'), 0);

      // A second startup with the exact same bad fingerprint must not alert again.
      const sentOnSecondRun: string[] = [];
      await checkCatalogApprovalAtStartup({
        ownerPhone,
        send: async (body) => { sentOnSecondRun.push(body); },
      });
      assert.equal(sentOnSecondRun.length, 0, 'no duplicate alert for the same bad fingerprint');
    } finally {
      if (priorHash === undefined) delete process.env.APPROVED_CATALOG_SHA256;
      else process.env.APPROVED_CATALOG_SHA256 = priorHash;
    }
  } finally {
    db.exec('rollback');
  }
}

test('startup catalog-approval check alerts the owner exactly once on a mismatch, never when approved', run);
