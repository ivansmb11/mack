import { Module } from "@nestjs/common";
import { HermesApi } from "../bots/hermes-api.js";
import { DsaModule } from "../dsa/dsa.module.js";
import { PendingApprovals } from "./pending-approvals.js";
import { ThreadsService } from "./threads.service.js";

@Module({ imports: [DsaModule], providers: [HermesApi, ThreadsService, PendingApprovals], exports: [HermesApi, ThreadsService, PendingApprovals] })
export class ThreadsModule {}
