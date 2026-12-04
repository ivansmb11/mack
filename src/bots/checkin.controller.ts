import { BadRequestException, Body, Controller, Get, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { CheckinService } from "./checkin.service.js";

const EnableSchema = z.object({ schedule: z.string().trim().min(1).optional(), timezone: z.string().optional() });

@Controller("api/checkin")
export class CheckinController {
  constructor(private readonly checkin: CheckinService) {}

  @Get()
  digest(@Query("since") since?: string) {
    if (since === undefined) return this.checkin.digest();
    const date = new Date(since);
    if (Number.isNaN(date.getTime())) throw new BadRequestException("since debe ser una fecha ISO");
    return this.checkin.digest(date);
  }

  @Post("enable")
  enable(@Body({ schema: EnableSchema }) opts: z.output<typeof EnableSchema>) {
    return this.checkin.enable(opts);
  }
}
