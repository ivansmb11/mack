import { Module } from "@nestjs/common";
import { DsaModule } from "../dsa/dsa.module.js";
import { ThreadsModule } from "../threads/threads.module.js";
import { EvalsController } from "./evals.controller.js";
import { EvalsService } from "./evals.service.js";

@Module({ imports: [DsaModule, ThreadsModule], controllers: [EvalsController], providers: [EvalsService], exports: [EvalsService] })
export class EvalsModule {}
