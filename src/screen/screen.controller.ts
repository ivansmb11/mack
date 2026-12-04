import { Controller, Get, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { ScreenService } from "./screen.service.js";

@Controller("api/bots/:name/screen")
export class ScreenController {
  constructor(private readonly screen: ScreenService) {}

  @Get()
  status(@Param("name") name: string) {
    return this.screen.status(name);
  }

  @Get("thumbnail")
  async thumbnail(@Param("name") name: string, @Res() res: Response) {
    const jpeg = await this.screen.thumbnail(name);
    if (!jpeg) return void res.status(204).end();
    res.type("image/jpeg").set("cache-control", "no-store").send(jpeg);
  }

  @Post("takeover")
  takeOver(@Param("name") name: string) {
    return this.screen.takeOver(name);
  }

  @Post("handback")
  handBack(@Param("name") name: string) {
    return this.screen.handBack(name);
  }

  @Post("ticket")
  ticket(@Param("name") name: string) {
    return this.screen.ticket(name);
  }
}
