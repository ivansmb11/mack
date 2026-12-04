import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { Public } from "../auth/token.guard.js";
import { ConnectionsService } from "./connections.service.js";

const ConnectionSchema = z.object({
  name: z.string().trim().min(1).max(48),
  url: z.url().refine((u) => /^https:\/\//.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(u), "Usa https (o localhost para pruebas)"),
  auth: z.enum(["oauth", "none"]).default("oauth"),
});

@Controller("api/bots/:name/connections")
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get()
  list(@Param("name") name: string) {
    return this.connections.list(name);
  }

  @Post()
  add(@Param("name") name: string, @Body({ schema: ConnectionSchema }) input: z.output<typeof ConnectionSchema>) {
    return this.connections.add(name, input);
  }

  @Delete(":server")
  @HttpCode(204)
  remove(@Param("name") name: string, @Param("server") server: string) {
    return this.connections.remove(name, server);
  }

  @Post(":server/connect")
  connect(@Param("name") name: string, @Param("server") server: string) {
    return this.connections.connect(name, server);
  }

  @Get("flows/:flowId")
  flow(@Param("name") name: string, @Param("flowId") flowId: string) {
    return this.connections.flow(name, flowId);
  }
}

@Controller("api/connections")
export class CatalogController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get("catalog")
  catalog() {
    return this.connections.catalog();
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Where OAuth providers send Iván's browser back; it carries no Mack token, so Hermes' state check is the gate. */
@Public()
@Controller("oauth/mcp/callback")
export class OAuthCallbackController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get(":server")
  @Header("content-type", "text/html; charset=utf-8")
  @Header("cache-control", "no-store")
  async callback(@Param("server") server: string, @Query() query: Record<string, string | undefined>) {
    const { ok, bot } = await this.connections.callback(server, query);
    const back = bot ? `/#/bot/${encodeURIComponent(bot)}` : "/";
    const title = ok && !query.error ? "Conectado" : "No se pudo conectar";
    const detail = ok && !query.error
      ? `${escapeHtml(server)} quedó conectado${bot ? ` a ${escapeHtml(bot)}` : ""}. Mack recarga a los bots en unos segundos.`
      : "El permiso expiró, se canceló o ya se había usado. Vuelve a Mack e inténtalo otra vez.";
    return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.4rem">${title}</h1><p>${detail}</p><p><a href="${back}">Volver a Mack</a></p></body>`;
  }
}
