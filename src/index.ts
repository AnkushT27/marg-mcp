#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CloudApiAdapter } from "./adapters/cloud-api.js";
import { LocalDbfAdapter } from "./adapters/local-dbf.js";
import { HELP, parseConfig } from "./config.js";
import { IdempotencyStore } from "./idempotency.js";
import { createMargServer } from "./tools.js";
import { CreateOrderResult, MargAdapter } from "./types.js";
import { VERSION } from "./version.js";

const log = (msg: string) => process.stderr.write(`[marg-mcp] ${msg}\n`);

async function main() {
  let cfg;
  try {
    cfg = parseConfig(process.argv.slice(2), process.env);
  } catch (e: unknown) {
    log(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }

  if (cfg === "help") {
    process.stderr.write(HELP + "\n");
    return;
  }
  if (cfg === "version") {
    process.stderr.write(VERSION + "\n");
    return;
  }

  let adapter: MargAdapter;
  if (cfg.mode === "local" && cfg.local) {
    adapter = new LocalDbfAdapter({
      dataDir: cfg.local.dataDir,
      companySubdir: cfg.local.companySubdir,
      cacheTtlMs: cfg.local.cacheTtlMs,
      writesEnabled: cfg.allowWrites,
    });
    log(`Starting v${VERSION} in LOCAL DBF mode (dir: ${cfg.local.dataDir}, writes: ${cfg.allowWrites})`);
  } else if (cfg.mode === "cloud" && cfg.cloud) {
    adapter = new CloudApiAdapter({
      baseUrl: cfg.cloud.baseUrl,
      companyCode: cfg.cloud.companyCode,
      margId: cfg.cloud.margId,
      decryptionKey: cfg.cloud.decryptionKey,
      salesmanId: cfg.cloud.salesmanId,
      userType: cfg.cloud.userType,
      maxConcurrency: cfg.cloud.maxConcurrency,
      timeoutMs: cfg.cloud.timeoutMs,
      cacheTtlMs: cfg.cloud.cacheTtlMs,
      writesEnabled: cfg.allowWrites,
    });
    log(`Starting v${VERSION} in CLOUD API mode (company: ${cfg.cloud.companyCode}, writes: ${cfg.allowWrites})`);
  } else {
    log("Invalid server configuration.");
    process.exit(2);
  }

  const idempotencyStore = new IdempotencyStore<Omit<CreateOrderResult, "replayed">>({
    ttlMs: cfg.idempotencyTtlMs,
    filePath: cfg.idempotencyFile,
  });

  const { server } = await createMargServer({
    adapter,
    allowWrites: cfg.allowWrites,
    idempotencyStore,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  log(err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
