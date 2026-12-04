import { z } from "zod";

const GithubEvent = z.string().regex(/^[a-z_]+$/, "Nombre de evento de GitHub, p. ej. pull_request");

export const TriggerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["webhook", "github"]).default("webhook"),
  instructions: z.string().trim().min(1).max(4_000),
  githubEvents: z.array(GithubEvent).max(30).default([]),
});
export type TriggerInput = z.output<typeof TriggerSchema>;

export const TriggerPatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  instructions: z.string().trim().min(1).max(4_000).optional(),
  githubEvents: z.array(GithubEvent).max(30).optional(),
  enabled: z.boolean().optional(),
});
export type TriggerPatch = z.output<typeof TriggerPatchSchema>;

export const TestEventSchema = z.object({ payload: z.unknown(), eventName: z.string().optional() });
