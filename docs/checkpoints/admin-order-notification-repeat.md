# Checkpoint — Admin repeated order notification

Updated: 2026-12-30 (Asia/Aden)

## Ownership / source
- Repository: `adnanabderab2016-sys/Alnaqeep-trading-portal`
- Fix branch: `fix/admin-order-notification-repeat`
- Base SHA: `aff5d4940610b172cfbc168cbd034acb4f8a790c`
- Scope: admin Realtime toast, sound and desktop notification behavior only.

## Root cause
The shared Realtime channel intentionally invokes handlers with a synthetic `{ source: "polling", channel }` payload every 15 seconds when the WebSocket is broken, and invokes callbacks without a payload after the browser comes online. The admin layout previously treated every callback except `notifications` as a newly inserted order. That caused recurring “new order” toast/sound/desktop alerts without any new order.

## Fix
- Only `schema=public, table=orders, eventType=INSERT` payloads containing a real order id can trigger a new-order alert.
- Polling, online reconnect, notification-table and non-INSERT events are ignored as new-order alerts; polling/online only refresh order counts.
- Deduplicate each order ID for five minutes in memory and same-origin localStorage to cover duplicate delivery and multiple admin tabs.
- Added regression tests for actual INSERT acceptance, polling/online suppression, other-table/update suppression, deduplication and expiry.
- Extended PR CI to include the security integration branch.

## Evidence / data safety
- No order creation or notification rows were inserted, changed, or deleted during this fix.
- No production data or Supabase tables were modified.
- Automated tests/build are pending CI on the exact final SHA; do not report PASS until completed.
- No merge to main or production deployment performed.
