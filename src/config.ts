import { MargMode } from "./types.js";
import { VERSION } from "./version.js";

export interface MargServerConfig {
  mode: MargMode;
  allowWrites: boolean;
  idempotencyTtlMs: number;
  idempotencyFile?: string;
  local?: {
    dataDir: string;
    companySubdir?: string;
    cacheTtlMs: number;
  };
  cloud?: {
    baseUrl: string;
    companyCode: string;
    margId: string;
    decryptionKey: string;
    salesmanId: string;
    userType: string;
    maxConcurrency: number;
    timeoutMs: number;
    cacheTtlMs: number;
  };
}

export const HELP = `marg-mcp v${VERSION} - Open-source MCP server for Marg ERP 9+

Usage:
  marg-mcp [options]

Options:
  -h, --help       Show this help message
  -v, --version    Show version number
  --mode <mode>    Force mode: local | cloud | auto (default: auto)
  --data-dir <dir> Local Marg ERP DBF data directory

Environment Variables:
  MARG_MODE               auto (default), local, or cloud
  MARG_DATA_DIR           Path to Marg ERP company folder with .DBF files (Local mode)
  MARG_COMPANY_SUBDIR     Optional company subfolder under MARG_DATA_DIR
  MARG_COMPANY_CODE       Marg Cloud company code (Cloud mode)
  MARG_ID                 Marg Cloud eBusiness MargID (Cloud mode)
  MARG_DECRYPTION_KEY     Marg Cloud 128-bit AES decryption key (Cloud mode)
  MARG_API_URL            Optional override for Marg Cloud API base URL
  MARG_ALLOW_WRITES       Set to "true" to enable create_order (default: false)
  MARG_IDEMPOTENCY_TTL_MS Idempotency cache TTL in milliseconds (default: 86400000)
  MARG_IDEMPOTENCY_FILE   Optional path to persist idempotency keys across restarts
`;

function parseBool(v: string | undefined, fallback = false): boolean {
  if (!v) return fallback;
  const s = v.trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

function parsePositiveInt(v: string | undefined, fallback: number): number {
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function parseConfig(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env
): MargServerConfig | "help" | "version" {
  let cliMode: string | undefined;
  let cliDataDir: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") return "help";
    if (arg === "-v" || arg === "--version") return "version";
    if (arg === "--mode" && argv[i + 1]) {
      cliMode = argv[++i];
    } else if (arg === "--data-dir" && argv[i + 1]) {
      cliDataDir = argv[++i];
    }
  }

  const requestedMode = (cliMode || env.MARG_MODE || "auto").trim().toLowerCase();
  const dataDir = (cliDataDir || env.MARG_DATA_DIR || "").trim();
  const companyCode = (env.MARG_COMPANY_CODE || "").trim();
  const margId = (env.MARG_ID || "").trim();
  const decryptionKey = (env.MARG_DECRYPTION_KEY || "").trim();

  const hasLocal = dataDir.length > 0;
  const hasCloud = companyCode.length > 0 && margId.length > 0 && decryptionKey.length > 0;

  let resolvedMode: MargMode;
  if (requestedMode === "local") {
    if (!hasLocal) {
      throw new Error("MARG_MODE=local requires MARG_DATA_DIR (or --data-dir) to be set.");
    }
    resolvedMode = "local";
  } else if (requestedMode === "cloud") {
    if (!hasCloud) {
      throw new Error("MARG_MODE=cloud requires MARG_COMPANY_CODE, MARG_ID, and MARG_DECRYPTION_KEY.");
    }
    resolvedMode = "cloud";
  } else if (requestedMode === "auto") {
    if (hasLocal) {
      resolvedMode = "local";
    } else if (hasCloud) {
      resolvedMode = "cloud";
    } else {
      throw new Error(
        "No Marg ERP data source configured. Set MARG_DATA_DIR for Local DBF mode, or MARG_COMPANY_CODE + MARG_ID + MARG_DECRYPTION_KEY for Marg Cloud API mode."
      );
    }
  } else {
    throw new Error(`Invalid MARG_MODE "${requestedMode}". Use "auto", "local", or "cloud".`);
  }

  const allowWrites = parseBool(env.MARG_ALLOW_WRITES, false);
  const idempotencyTtlMs = parsePositiveInt(env.MARG_IDEMPOTENCY_TTL_MS, 24 * 60 * 60 * 1000);
  const idempotencyFile = env.MARG_IDEMPOTENCY_FILE?.trim() || undefined;
  const cacheTtlMs = parsePositiveInt(env.MARG_CACHE_TTL_MS, 5000);

  if (resolvedMode === "local") {
    return {
      mode: "local",
      allowWrites,
      idempotencyTtlMs,
      idempotencyFile,
      local: {
        dataDir,
        companySubdir: env.MARG_COMPANY_SUBDIR?.trim() || undefined,
        cacheTtlMs,
      },
    };
  }

  return {
    mode: "cloud",
    allowWrites,
    idempotencyTtlMs,
    idempotencyFile,
    cloud: {
      baseUrl: (env.MARG_API_URL || "https://corporate.margerp.com/api/eOnlineData").replace(/\/+$/, ""),
      companyCode,
      margId,
      decryptionKey,
      salesmanId: (env.MARG_SALESMAN_ID || "").trim(),
      userType: (env.MARG_USER_TYPE || "S").trim(),
      maxConcurrency: parsePositiveInt(env.MARG_MAX_CONCURRENCY, 4),
      timeoutMs: parsePositiveInt(env.MARG_TIMEOUT_MS, 30000),
      cacheTtlMs,
    },
  };
}
