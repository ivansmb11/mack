import { timingSafeEqual } from "node:crypto";
import { type CanActivate, type ExecutionContext, Inject, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";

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
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const provided = context.switchToHttp().getRequest<Request>().headers.authorization?.replace(/^Bearer /, "") ?? "";
    if (!safeEqual(provided, this.token)) throw new UnauthorizedException();
    return true;
  }
}
