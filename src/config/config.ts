import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

export const PROJECT_ROOT = findProjectRoot(import.meta.dirname);

const expandHome = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

const PriceSchema = z.object({ inputPerMTok: z.number(), outputPerMTok: z.number() });

const ConfigSchema = z.object({
  domain: z.string(),
  /** Base URL outside services use to reach /hooks; defaults to https://<domain>. */
  publicUrl: z.string().url().optional(),
  /** Where Iván's browser opens Mack; OAuth providers send him back here. Defaults to https://<domain>. */
  appUrl: z.string().url().optional(),
  server: z.object({ host: z.string(), port: z.number().int() }),
  hermes: z.object({
    bin: z.string(),
    home: z.string().transform(expandHome),
    orchestrator: z.string(),
    apiUrl: z.url().transform((u) => u.replace(/\/$/, "")),
    /** Hermes' own dashboard API, loopback only: Mack drives its MCP OAuth flows through it. */
    dashboardUrl: z.url().default("http://127.0.0.1:9119").transform((u) => u.replace(/\/$/, "")),
    inheritEnv: z.array(z.string()),
  }),
  dataDir: z.string().transform(expandHome),
  factory: z.object({
    imageName: z.string(),
    defaultModel: z.string(),
    maxConcurrent: z.number().int().min(1),
    /** Every pack is mounted into each sandbox; skill names must not collide across packs. */
    skillPacks: z.array(z.string()).min(1),
    repoRoots: z.array(z.string().transform(expandHome)).min(1),
  }),
  guardrails: z
    .object({
      reviewModel: z.string().default("claude-haiku-5-5"),
      helperModel: z.string().default("claude-haiku-5-5"),
      /** How long a bot waits for Iván to answer an approval before Hermes denies it and the bot carries on. */
      approvalMinutes: z.number().int().min(1).max(1440).default(15),
      sandbox: z
        .object({
          image: z.string().default("nousresearch/hermes-sandbox:desktop"),
          cpus: z.number().positive().default(1),
          memoryMb: z.number().int().min(512).default(2560),
          /** OCI runtime for the bots' containers; null runs them on plain runc. */
          runtime: z.string().nullable().default("io.containerd.runsc.v1"),
          /** Docker CLI pointed at the bots' VM; the same wrapper Hermes gets as HERMES_DOCKER_BINARY. */
          docker: z.string().default("~/.mack/bin/bots-docker").transform(expandHome),
        })
        .prefault({}),
    })
    .prefault({}),
  pricing: z.record(z.string(), PriceSchema).nullish().transform((p) => p ?? {}),
});

export type MackConfig = z.infer<typeof ConfigSchema>;
export type Price = z.infer<typeof PriceSchema>;

export function loadConfig(path = process.env.MACK_CONFIG ?? join(PROJECT_ROOT, "mack.config.yaml")): MackConfig {
  const config = ConfigSchema.parse(parse(readFileSync(path, "utf8")));
  const envFile = join(config.dataDir, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  return config;
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name} (set it in ~/.mack/.env)`);
  return value;
}

/** Works from both src/ (tests) and dist/ (runtime): the root is the nearest dir with mack.config.yaml. */
function findProjectRoot(from: string): string {
  for (let dir = from; dir !== dirname(dir); dir = dirname(dir)) if (existsSync(join(dir, "mack.config.yaml"))) return dir;
  throw new Error(`mack.config.yaml not found above ${from}`);
}

export const MACK_CONFIG = Symbol("MACK_CONFIG");
