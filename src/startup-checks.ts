// FIX0 (live test, 27 Nov 2026): catalog.md was edited without updating
// APPROVED_CATALOG_SHA256, so every search_catalog call failed closed and
// nobody noticed until the live run. This makes that mismatch loud: one
// owner alert per bad fingerprint (never a repeat for the same hash), plus
// the wa_catalog_approved gauge for the dashboard. Kept out of server.ts so
// it can be unit tested without starting the real HTTP server.
import { getOrCreateCustomer } from './agent/shared';
import { deliverOwnerAlert } from './alerts';
import { checkCatalogApproval } from './catalog';
import { createLogger } from './obs/logger';
import { setCatalogApproved } from './obs/metrics';

const log = createLogger();

export interface CatalogApprovalAlertDeps {
  ownerPhone: string | undefined;
  send: ((body: string) => Promise<void>) | undefined;
}

export async function checkCatalogApprovalAtStartup(
  deps: CatalogApprovalAlertDeps,
): Promise<void> {
  const approval = checkCatalogApproval();
  setCatalogApproved(approval.ok);
  if (approval.ok) return;

  log.error('catalog not approved at startup: policy answers are failing closed', {
    reason: approval.reason,
  });

  if (!deps.ownerPhone || !deps.send) return;
  const owner = getOrCreateCustomer(deps.ownerPhone.replace(/\D/g, ''));
  try {
    await deliverOwnerAlert({
      kind: 'catalog_mismatch',
      eventKey: `catalog-mismatch:${approval.fingerprint}`,
      customerId: owner.id,
      reason:
        'catalog.md changed but APPROVED_CATALOG_SHA256 was not updated; policy answers are failing closed.',
      send: deps.send,
    });
  } catch (error) {
    log.error('catalog mismatch owner alert failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
