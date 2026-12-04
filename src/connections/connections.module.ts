import { Module } from "@nestjs/common";
import { DsaModule } from "../dsa/dsa.module.js";
import { CatalogController, ConnectionsController, OAuthCallbackController } from "./connections.controller.js";
import { ConnectionsService } from "./connections.service.js";

@Module({
  imports: [DsaModule],
  controllers: [ConnectionsController, CatalogController, OAuthCallbackController],
  providers: [ConnectionsService],
  exports: [ConnectionsService],
})
export class ConnectionsModule {}
