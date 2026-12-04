import { Controller, Get, Param, Post } from "@nestjs/common";
import { ScreenService } from "./screen.service.js";

@Controller("api/bots/:name/screen")
export class ScreenController {
  constructor(private readonly screen: ScreenService) {}

  @Get()
  status(@Param("name") name: string) {
    return this.screen.status(name);
  }

  @Post("start")
  start(@Param("name") name: string) {
    return this.screen.start(name);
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
