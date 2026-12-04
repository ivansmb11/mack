import { Module } from "@nestjs/common";
import { DsaModule } from "../dsa/dsa.module.js";
import { ThreadsModule } from "../threads/threads.module.js";
import { MatrixController } from "./matrix.controller.js";
import { MatrixService } from "./matrix.service.js";

@Module({ imports: [DsaModule, ThreadsModule], controllers: [MatrixController], providers: [MatrixService], exports: [MatrixService] })
export class MatrixModule {}
