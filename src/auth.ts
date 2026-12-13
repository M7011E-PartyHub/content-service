import type { RequestHandler } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { HttpError } from "./http.js";

export type Role = "guest" | "player" | "host" | "moderator" | "admin";

export interface AuthUser {
  id: string;
  roles: string[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export interface AuthOptions {
  issuer: string;
  /** Key source. Production uses the Keycloak JWKS; tests pass a local key. */
  getKey: JWTVerifyGetKey;
}

export function remoteKeys(jwksUri: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(jwksUri), { cooldownDuration: 10_000, timeoutDuration: 5_000 });
}

/** Checks signature, issuer and expiry of the Keycloak access token and exposes id and roles. */
export function authenticate(options: AuthOptions): RequestHandler {
  return async (req, _res, next) => {
    const header = req.header("authorization");
    const match = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    if (!match?.[1]) {
      next(new HttpError(401, "unauthorized", "Missing bearer token"));
      return;
    }
    try {
      const { payload } = await jwtVerify(match[1], options.getKey, {
        issuer: options.issuer,
        algorithms: ["RS256"],
      });
      if (!payload.sub) throw new Error("token has no subject");
      const realmAccess = payload.realm_access as { roles?: unknown } | undefined;
      const roles = Array.isArray(realmAccess?.roles)
        ? realmAccess.roles.filter((r): r is string => typeof r === "string")
        : [];
      req.user = { id: payload.sub, roles };
      next();
    } catch {
      next(new HttpError(401, "unauthorized", "Invalid or expired token"));
    }
  };
}

const CREATOR_ROLES: Role[] = ["player", "host", "moderator", "admin"];
const STAFF_ROLES: Role[] = ["moderator", "admin"];

export const hasAnyRole = (user: AuthUser | undefined, roles: readonly string[]): boolean =>
  !!user && user.roles.some((r) => roles.includes(r));

export const isStaff = (user: AuthUser | undefined): boolean => hasAnyRole(user, STAFF_ROLES);

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, "unauthorized", "Missing bearer token"));
    if (!hasAnyRole(req.user, roles)) {
      return next(new HttpError(403, "forbidden", `Requires one of the roles: ${roles.join(", ")}`));
    }
    next();
  };
}

/** Guests can play but not write: creating packs, sharing and reporting need a real account. */
export const requireMember = requireRole(...CREATOR_ROLES);
export const requireStaff = requireRole(...STAFF_ROLES);
