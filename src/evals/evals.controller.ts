import { Body, Controller, Delete, Get, HttpCode, Param, Post } from "@nestjs/common";
import type { z } from "zod";
import { EvalCaseInputSchema, EvalStartSchema } from "./evals.schemas.js";
import { EvalsService } from "./evals.service.js";

@Controller("api/bots/:name/evals")
export class EvalsController {
  constructor(private readonly evals: EvalsService) {}

  @Get("cases")
  cases(@Param("name") name: string) {
    return this.evals.cases(name);
  }

  @Post("cases")
  addCase(@Param("name") name: string, @Body({ schema: EvalCaseInputSchema }) input: z.output<typeof EvalCaseInputSchema>) {
    return this.evals.addCase(name, input);
  }

  @Delete("cases/:id")
  @HttpCode(204)
  removeCase(@Param("name") name: string, @Param("id") id: string) {
    return this.evals.removeCase(name, id);
  }

  @Get("runs")
  runs(@Param("name") name: string) {
    return this.evals.runs(name);
  }

  @Post("runs")
  start(@Param("name") name: string, @Body({ schema: EvalStartSchema }) body: z.output<typeof EvalStartSchema>) {
    return this.evals.start(name, body);
  }

  @Get("runs/:id")
  run(@Param("name") name: string, @Param("id") id: string) {
    return this.evals.run(name, id);
  }
}
