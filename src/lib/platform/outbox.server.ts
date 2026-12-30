/**
 * Server-only Transactional Outbox worker.
 *
 * All queue mutation RPCs are called through the service-role client here.
 * Browser callers must go through outbox.functions.ts, which verifies staff
 * identity before loading this module.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { invalidate } from "./cache";
import { queueBudget, type QueueName } from "./queues";

interface OutboxEvent {
  id: string;
  event_key: string;
  queue: QueueName;
  topic: string;
  payload: Record<string, unknown> | null;
  attempts: number;
  max_attempts: number;
}

export interface DrainResult {
  claimed: number;
  processed: number;
  duplicates: number;
  retried: number;
  dead: number;
}

export interface QueueStatRow {
  queue: QueueName;
  status: "pending" | "processing" | "done" | "dead";
  count: number;
  oldest: string | null;
}

function consumersFor(topic: string): string[] {
  const consumers: string[] = [];
  if (["order.created.analytics", "price.changed", "import.finished"].includes(topic)) {
    consumers.push("analytics.snapshots");
  }
  if (topic === "import.reforecast") consumers.push("search.reindex");
  if (["order.created", "order.status_changed"].includes(topic)) {
    consumers.push("orders.cache");
  }
  return consumers;
}

async function acknowledge(
  eventId: string,
  consumer: string,
  result: Record<string, unknown>,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("outbox_ack", {
    _id: eventId,
    _consumer: consumer,
    _result: result as never,
  } as never);
  if (error) throw new Error("outbox_ack_failed");
  return Boolean(data);
}

async function recordFailure(eventId: string, error: unknown): Promise<"dead" | "retry"> {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "unknown_error";
  const { data, error: rpcError } = await supabaseAdmin.rpc("outbox_fail", {
    _id: eventId,
    _error: message.slice(0, 500),
  } as never);
  if (rpcError) throw new Error("outbox_failure_record_failed");
  return String(data ?? "retry") === "dead" ? "dead" : "retry";
}

async function runConsumer(
  event: OutboxEvent,
  consumer: string,
): Promise<Record<string, unknown>> {
  if (consumer === "analytics.snapshots") {
    const { error } = await supabaseAdmin.rpc("ai_refresh_snapshots_if_dirty", {
      _force: false,
      _source: "outbox",
    } as never);
    if (error) throw new Error("analytics_snapshot_refresh_failed");
    invalidate("default:ai");
    invalidate("default:reports");
    return { topic: event.topic, refreshed: true };
  }

  if (consumer === "search.reindex") {
    let remaining = 0;
    for (let batch = 0; batch < 20; batch += 1) {
      const { data, error } = await supabaseAdmin.rpc("reindex_search", {
        _batch: 500,
      } as never);
      if (error) throw new Error("search_reindex_failed");
      const row = (Array.isArray(data) ? data[0] : data) as
        | { remaining?: number }
        | null;
      remaining = Number(row?.remaining ?? 0);
      if (remaining <= 0) break;
    }
    invalidate("default:catalog");
    return { topic: event.topic, remaining };
  }

  if (consumer === "orders.cache") {
    invalidate("default:orders");
    const orderId = event.payload?.["order_id"];
    if (typeof orderId === "string") invalidate(`default:order:${orderId}`);
    return { topic: event.topic, invalidated: true };
  }

  throw new Error("unknown_outbox_consumer");
}

export async function drainQueueWithServiceRole(
  queue: QueueName,
  userId: string,
): Promise<DrainResult> {
  const budget = queueBudget(queue);
  const result: DrainResult = {
    claimed: 0,
    processed: 0,
    duplicates: 0,
    retried: 0,
    dead: 0,
  };

  // Keep each server-function invocation bounded. Remaining events are
  // claimed in subsequent poll cycles using the same lease/idempotency rules.
  const claimLimit = Math.min(budget.batchSize, 3);
  const { data, error } = await supabaseAdmin.rpc("outbox_claim", {
    _queue: queue,
    _limit: claimLimit,
    _lease_seconds: budget.leaseSeconds,
    _worker: `staff-${userId.slice(0, 8)}-${queue}`,
  } as never);
  if (error) throw new Error("outbox_claim_failed");

  const events = (data ?? []) as unknown as OutboxEvent[];
  result.claimed = events.length;

  for (const event of events) {
    const targets = consumersFor(event.topic);
    try {
      if (targets.length === 0) {
        const fresh = await acknowledge(event.id, "noop", {
          reason: "no_consumer",
          topic: event.topic,
        });
        if (fresh) result.processed += 1;
        else result.duplicates += 1;
        continue;
      }

      for (const consumer of targets) {
        const payload = await runConsumer(event, consumer);
        const fresh = await acknowledge(event.id, consumer, payload);
        if (fresh) result.processed += 1;
        else result.duplicates += 1;
      }
    } catch (error) {
      const outcome = await recordFailure(event.id, error);
      if (outcome === "dead") result.dead += 1;
      else result.retried += 1;
    }
  }

  return result;
}

export async function recoverStuckEventsWithServiceRole(): Promise<{
  recovered: number;
  dead: number;
}> {
  const { data, error } = await supabaseAdmin.rpc("outbox_recover_stuck" as never);
  if (error) throw new Error("outbox_recovery_failed");
  const row = (Array.isArray(data) ? data[0] : data) as
    | { recovered?: number; dead?: number }
    | null;
  return {
    recovered: Number(row?.recovered ?? 0),
    dead: Number(row?.dead ?? 0),
  };
}

export async function queueStatsWithServiceRole(): Promise<QueueStatRow[]> {
  const { data, error } = await supabaseAdmin.rpc("outbox_stats" as never);
  if (error) throw new Error("outbox_stats_failed");
  return ((data ?? []) as unknown as QueueStatRow[]).map((row) => ({
    ...row,
    count: Number(row.count),
  }));
}
