import { Module } from "@nestjs/common";
import { DsaModule } from "../dsa/dsa.module.js";
import { MatrixModule } from "../matrix/matrix.module.js";
import { ThreadsModule } from "../threads/threads.module.js";
import { TriggersModule } from "../triggers/triggers.module.js";
import { BotsController } from "./bots.controller.js";
import { BotsService } from "./bots.service.js";
import { BudgetGuard } from "./budget-guard.service.js";
import { CheckinController } from "./checkin.controller.js";
import { CheckinService } from "./checkin.service.js";
import { GroupsController } from "./groups.controller.js";
import { GroupsService } from "./groups.service.js";

@Module({
  imports: [DsaModule, ThreadsModule, MatrixModule, TriggersModule],
  controllers: [BotsController, GroupsController, CheckinController],
  providers: [BotsService, GroupsService, CheckinService, BudgetGuard],
})
export class BotsModule {}
