import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, type RawBodyRequest, Req } from "@nestjs/common";
import type { Request } from "express";
import { Public } from "../auth/token.guard.js";
import {
  TestEventSchema,
  type TriggerInput,
  type TriggerPatch,
  TriggerPatchSchema,
  TriggerSchema,
} from "./triggers.schemas.js";
import { TriggersService } from "./triggers.service.js";
import type { z } from "zod";

@Controller("api/bots/:name/triggers")
export class TriggersController {
  constructor(private readonly triggers: TriggersService) {}

  @Get()
  list(@Param("name") name: string) {
    return this.triggers.list(name);
  }

  @Post()
  create(@Param("name") name: string, @Body({ schema: TriggerSchema }) input: TriggerInput) {
    return this.triggers.create(name, input);
  }

  @Patch(":id")
  update(@Param("name") name: string, @Param("id") id: string, @Body({ schema: TriggerPatchSchema }) patch: TriggerPatch) {
    return this.triggers.update(name, id, patch);
  }

  @Delete(":id")
  @HttpCode(204)
  remove(@Param("name") name: string, @Param("id") id: string) {
    return this.triggers.remove(name, id);
  }

  @Post(":id/test")
  @HttpCode(202)
  test(@Param("name") name: string, @Param("id") id: string, @Body({ schema: TestEventSchema }) body: z.output<typeof TestEventSchema>) {
    return this.triggers.test(name, id, body.payload, body.eventName);
  }
}

/** The one route outside services call; each trigger authenticates its sender with its own secret, not MACK_TOKEN. */
@Public()
@Controller("hooks")
export class HooksController {
  constructor(private readonly triggers: TriggersService) {}

  @Post(":id")
  @HttpCode(202)
  receive(@Param("id") id: string, @Req() req: RawBodyRequest<Request>) {
    return this.triggers.receive(id, { headers: req.headers, rawBody: req.rawBody ?? Buffer.alloc(0), body: req.body });
  }
}
