import { z } from "zod";
import { CheckSchema } from "./suite.js";

export const EvalCaseInputSchema = z
  .object({
    name: z.string().min(3).max(120),
    framing: z.enum(["chat", "trigger"]).default("chat"),
    instructions: z.string().min(5).optional(),
    prompt: z.string().min(3),
    checks: z.array(CheckSchema).min(1),
  })
  .refine((c) => c.framing !== "trigger" || c.instructions, { message: "Un caso de trigger necesita instructions", path: ["instructions"] });

export type EvalCaseInput = z.output<typeof EvalCaseInputSchema>;

export const EvalStartSchema = z.object({ only: z.array(z.string()).optional() });
