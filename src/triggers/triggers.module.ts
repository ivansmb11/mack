import { Module } from "@nestjs/common";
import { DsaModule } from "../dsa/dsa.module.js";
import { MatrixModule } from "../matrix/matrix.module.js";
import { HooksController, TriggersController } from "./triggers.controller.js";
import { TriggersService } from "./triggers.service.js";

@Module({
  imports: [DsaModule, MatrixModule],
  controllers: [TriggersController, HooksController],
  providers: [TriggersService],
  exports: [TriggersService],
})
export class TriggersModule {}
