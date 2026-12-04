import { Module } from "@nestjs/common";
import { type MackConfig, MACK_CONFIG } from "../config/config.js";
import { DsaModule } from "../dsa/dsa.module.js";
import { dashboardTokenFile, DISPLAY, type Display, hermesDisplay } from "./hermes-display.js";
import { dockerRfbConnector, dockerScreenGrabber, type RfbConnector, type ScreenGrabber } from "./rfb-relay.js";
import { ScreenController } from "./screen.controller.js";
import { RFB_CONNECTOR, SCREEN_GRABBER, ScreenService } from "./screen.service.js";

const dryRunDisplay: Display = {
  status: async () => ({ running: false, blocker: "MACK_DRY_RUN", holder: "agent", geometry: "1440x900" }),
  takeOver: async () => ({ running: false, blocker: "MACK_DRY_RUN", holder: "human", geometry: "1440x900" }),
  handBack: async () => ({ running: false, blocker: "MACK_DRY_RUN", holder: "agent", geometry: "1440x900" }),
};

@Module({
  imports: [DsaModule],
  controllers: [ScreenController],
  providers: [
    ScreenService,
    {
      provide: DISPLAY,
      inject: [MACK_CONFIG],
      useFactory: (config: MackConfig) =>
        process.env.MACK_DRY_RUN === "1" ? dryRunDisplay : hermesDisplay(config.hermes.dashboardUrl, dashboardTokenFile(config.dataDir)),
    },
    { provide: SCREEN_GRABBER, useValue: (async (dir) => (process.env.MACK_DRY_RUN === "1" ? null : dockerScreenGrabber(dir))) satisfies ScreenGrabber },
    { provide: RFB_CONNECTOR, useValue: ((dir) => (process.env.MACK_DRY_RUN === "1" ? null : dockerRfbConnector(dir))) satisfies RfbConnector },
  ],
})
export class ScreenModule {}
