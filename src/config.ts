export interface Config {
  port: number;
  databaseUrl: string;
  issuer: string;
  jwksUri: string;
  rabbitmqUrl: string | null;
  eventsExchange: string;
  userDeletedQueue: string;
  autoHideReports: number;
}

function int(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const issuer = env.KEYCLOAK_ISSUER ?? "http://localhost:8080/realms/partyhub";
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  return {
    port: int(env.PORT, 3004, "PORT"),
    databaseUrl,
    issuer,
    jwksUri: env.KEYCLOAK_JWKS_URI ?? `${issuer}/protocol/openid-connect/certs`,
    rabbitmqUrl: env.RABBITMQ_URL ? env.RABBITMQ_URL : null,
    eventsExchange: env.EVENTS_EXCHANGE ?? "partyhub.events",
    userDeletedQueue: env.USER_DELETED_QUEUE ?? "content.user-deleted",
    autoHideReports: int(env.AUTO_HIDE_REPORTS, 3, "AUTO_HIDE_REPORTS"),
  };
}
