import { timingSafeEqual } from "node:crypto";
import { type CanActivate, type ExecutionContext, Inject, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { orchestratorDenial, orchestratorToken, type TokenScope } from "./orchestrator-policy.js";

export type ScopedRequest = Request & { mackScope?: TokenScope };

/** Who is calling: Iván's own token, or Mack's narrower orchestrator token. */
export const requestScope = (req: Request): TokenScope => (req as ScopedRequest).mackScope ?? "owner";

const IS_PUBLIC = "mack:isPublic";
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const MACK_TOKEN = Symbol("MACK_TOKEN");

/** Constant-time string comparison. Compares bytes, not characters: a non-ASCII value has more bytes than letters. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Every route needs `Authorization: Bearer $MACK_TOKEN` unless marked @Public(). */
@Injectable()
export class TokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(MACK_TOKEN) private readonly token: string,
  ) {
    this.orchestratorToken = orchestratorToken(token);
  }

  private readonly orchestratorToken: string;

  canActivate(context: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<ScopedRequest>();
    const provided = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
    if (safeEqual(provided, this.token)) {
      req.mackScope = "owner";
      return true;
    }
    if (!safeEqual(provided, this.orchestratorToken)) throw new UnauthorizedException();
    const denial = orchestratorDenial({ method: req.method, path: req.path, body: req.body });
    if (denial) throw new ForbiddenException(denial);
    req.mackScope = "orchestrator";
    return true;
  }
}
