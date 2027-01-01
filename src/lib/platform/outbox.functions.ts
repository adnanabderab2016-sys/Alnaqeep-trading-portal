import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { QUEUES } from "./queues";

async function requireAdmin(context: unknown): Promise<void> {
  const auth = context as unknown as {
    supabase: {
      rpc: (
        name: "is_admin_any",
        args: { _uid: string },
      ) => Promise<{ data: unknown; error: unknown }>;
    };
    userId: string;
  };
  const { data, error } = await auth.supabase.rpc("is_admin_any", {
    _uid: auth.userId,
  });
  if (error || data !== true) throw new Error("forbidden");
}

/** Browser-facing proxy. Privileged queue RPCs execute only in outbox.server.ts. */
export const drainOutboxQueue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ queue: z.enum(QUEUES) }).parse(input))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const { drainQueueWithServiceRole } = await import("./outbox.server");
    return drainQueueWithServiceRole(data.queue, context.userId);
  });

/** Service-role recovery is gated by a fresh authenticated administrator check. */
export const recoverOutboxEvents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context);
    const { recoverStuckEventsWithServiceRole } = await import("./outbox.server");
    return recoverStuckEventsWithServiceRole();
  });

/** Service-role queue statistics are never read directly by browser RPC. */
export const readOutboxStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context);
    const { queueStatsWithServiceRole } = await import("./outbox.server");
    return queueStatsWithServiceRole();
  });
