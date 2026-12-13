import { SignJWT, generateKeyPair } from "jose";
import request from "supertest";
import type { Express } from "express";

export const ISSUER = "http://localhost:8080/realms/partyhub";

const pair = await generateKeyPair("RS256");
const otherPair = await generateKeyPair("RS256");

/** The service verifies against this key instead of downloading the Keycloak JWKS. */
export const getKey = async () => pair.publicKey;

export const users = {
  alice: "11111111-1111-4111-8111-111111111111",
  bob: "22222222-2222-4222-8222-222222222222",
  carol: "33333333-3333-4333-8333-333333333333",
  dave: "44444444-4444-4444-8444-444444444444",
  mod: "55555555-5555-4555-8555-555555555555",
  boss: "66666666-6666-4666-8666-666666666666",
  guest: "77777777-7777-4777-8777-777777777777",
  hostess: "88888888-8888-4888-8888-888888888888",
} as const;

export async function token(
  sub: string,
  roles: string[] = ["player"],
  options: { issuer?: string; expiresIn?: string; wrongKey?: boolean } = {},
): Promise<string> {
  return new SignJWT({ realm_access: { roles } })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject(sub)
    .setIssuer(options.issuer ?? ISSUER)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "1h")
    .sign(options.wrongKey ? otherPair.privateKey : pair.privateKey);
}

export const tokens = {
  alice: () => token(users.alice, ["player"]),
  bob: () => token(users.bob, ["player"]),
  carol: () => token(users.carol, ["player"]),
  dave: () => token(users.dave, ["player"]),
  mod: () => token(users.mod, ["player", "moderator"]),
  boss: () => token(users.boss, ["player", "admin"]),
  guest: () => token(users.guest, ["guest"]),
  host: () => token(users.hostess, ["player", "host"]),
};

type Method = "get" | "post" | "put" | "delete";

export function call(app: Express, method: Method, path: string, bearer?: string, body?: unknown) {
  let req = request(app)[method](path);
  if (bearer) req = req.set("Authorization", `Bearer ${bearer}`);
  if (body !== undefined) req = req.send(body as object);
  return req;
}

export const question = (n = 1) => ({
  text: `Question ${n}: what is ${n} + ${n}?`,
  options: [String(n), String(n * 2), String(n * 3)],
  correctIndex: 1,
  timeLimitSeconds: 15,
});

export const packBody = (overrides: Record<string, unknown> = {}) => ({
  title: "Movie night",
  description: "Quick questions about films",
  language: "en",
  visibility: "private",
  questions: [question(1), question(2)],
  ...overrides,
});
