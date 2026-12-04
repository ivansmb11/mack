import { Module } from "@nestjs/common";
import { type MackConfig, MACK_CONFIG } from "../config/config.js";
import { DsaController } from "./dsa.controller.js";
import { DsaService } from "./dsa.service.js";
import { dockerSandboxes, noSandboxes, SANDBOXES } from "./sandboxes.js";

@Module({
  controllers: [DsaController],
  providers: [
    DsaService,
    {
      provide: SANDBOXES,
      inject: [MACK_CONFIG],
      useFactory: (config: MackConfig) => (process.env.MACK_DRY_RUN === "1" ? noSandboxes : dockerSandboxes(config.guardrails.sandbox.docker)),
    },
  ],
  exports: [DsaService, SANDBOXES],
})
export class DsaModule {}
