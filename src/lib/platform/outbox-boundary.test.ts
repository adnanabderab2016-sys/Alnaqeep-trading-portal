import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const clientFacade = readFileSync(new URL("./outbox.ts", import.meta.url), "utf8");
const serverFunctions = readFileSync(
  new URL("./outbox.functions.ts", import.meta.url),
  "utf8",
);
const serverWorker = readFileSync(
  new URL("./outbox.server.ts", import.meta.url),
  "utf8",
);

describe("transactional outbox privilege boundary", () => {
  it("does not invoke service-role queue RPCs from the browser facade", () => {
    expect(clientFacade).not.toMatch(/\.rpc\(["']outbox_(claim|ack|fail|recover_stuck|stats)/);
  });

  it("requires a server-authenticated administrator check before privileged dispatch", () => {
    expect(serverFunctions).toContain(".middleware([requireSupabaseAuth])");
    expect(serverFunctions).toContain('rpc("is_admin_any"');
    expect(serverFunctions).toContain('if (error || data !== true) throw new Error("forbidden")');
    expect(serverFunctions).toContain('import("./outbox.server")');
  });

  it("keeps every privileged queue RPC behind the server-only service client", () => {
    expect(serverWorker).toContain('import { supabaseAdmin } from "@/integrations/supabase/client.server"');
    for (const rpc of [
      "outbox_claim",
      "outbox_ack",
      "outbox_fail",
      "outbox_recover_stuck",
      "outbox_stats",
    ]) {
      expect(serverWorker).toContain(`"${rpc}"`);
    }
  });
});
