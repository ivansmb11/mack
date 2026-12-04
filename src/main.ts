import "reflect-metadata";
import { type INestApplication, StandardSchemaValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { json } from "express";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./config/config.js";
import { WEB_DIST } from "./web/web.controller.js";

const CHAT_ROUTE = "/api/bots/:name/chat";
const CHAT_BODY_LIMIT = "60mb";
const DEFAULT_BODY_LIMIT = "1mb";

/** Shared by main and the e2e tests so both run the exact same HTTP pipeline. */
export function configureApp(app: NestExpressApplication): INestApplication {
  app.useBodyParser("text", { type: "application/yaml" });
  // Chat attachments travel as base64 JSON: MAX_ATTACHMENTS files of up to 20 MB, a third bigger once encoded.
  // Parsing runs before the token guard and /hooks is public, so only the chat route gets the big limit.
  app.use(CHAT_ROUTE, json({ limit: CHAT_BODY_LIMIT }));
  app.useBodyParser("json", { limit: DEFAULT_BODY_LIMIT });
  app.useStaticAssets(WEB_DIST, { index: false, maxAge: "1y", immutable: true });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.enableShutdownHooks();
  return app;
}

if (import.meta.main) {
  const { server, domain } = loadConfig();
  const app = configureApp(await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true }));
  await app.listen(server.port, server.host);
  console.log(`mack control plane on http://${server.host}:${server.port} → https://${domain}`);
}
