// OpenAPI description served by Swagger UI at /api/content/docs.

const err = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
});
const json = (ref: string) => ({ content: { "application/json": { schema: { $ref: `#/components/schemas/${ref}` } } } });
const idParam = (name: string) => ({ name, in: "path", required: true, schema: { type: "string", format: "uuid" } });
const secured = [{ bearerAuth: [] }];
const common = { 401: err("Missing or invalid token"), 403: err("Role or ownership missing"), 429: err("Rate limit") };

export const openApiDocument = {
  openapi: "3.0.3",
  info: {
    title: "PartyHub Content service",
    version: "1.0.0",
    description:
      "Question packs for the party games, plus reports and moderation. Every route needs a Keycloak access token. " +
      "Guests can read; creating, sharing and reporting need the player, host, moderator or admin role.",
  },
  servers: [{ url: "/" }],
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    schemas: {
      Error: {
        type: "object",
        properties: {
          error: {
            type: "object",
            properties: { code: { type: "string" }, message: { type: "string" }, details: {} },
            required: ["code", "message"],
          },
        },
      },
      QuestionInput: {
        type: "object",
        required: ["text", "options", "correctIndex"],
        properties: {
          text: { type: "string", maxLength: 300 },
          options: { type: "array", minItems: 2, maxItems: 4, items: { type: "string", maxLength: 100 } },
          correctIndex: { type: "integer", minimum: 0, maximum: 3 },
          timeLimitSeconds: { type: "integer", minimum: 5, maximum: 120, default: 20 },
        },
      },
      Question: {
        allOf: [
          { $ref: "#/components/schemas/QuestionInput" },
          {
            type: "object",
            properties: { id: { type: "string", format: "uuid" }, position: { type: "integer" } },
            description: "correctIndex is only returned to the owner, hosts and moderators.",
          },
        ],
      },
      PackInput: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 3, maxLength: 80 },
          description: { type: "string", maxLength: 500 },
          language: { type: "string", enum: ["en", "es", "sv"], default: "en" },
          visibility: { type: "string", enum: ["private", "public"], default: "private" },
          questions: { type: "array", maxItems: 50, items: { $ref: "#/components/schemas/QuestionInput" } },
        },
      },
      Pack: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          ownerId: { type: "string" },
          title: { type: "string" },
          description: { type: "string" },
          language: { type: "string" },
          visibility: { type: "string", enum: ["private", "public"] },
          status: { type: "string", enum: ["active", "hidden"] },
          hiddenReason: { type: "string", enum: ["auto", "moderator"], nullable: true },
          isOwner: { type: "boolean" },
          questionCount: { type: "integer" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          questions: { type: "array", items: { $ref: "#/components/schemas/Question" } },
        },
      },
      PackList: {
        type: "object",
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/Pack" } },
          total: { type: "integer" },
          limit: { type: "integer" },
          offset: { type: "integer" },
        },
      },
      ReportInput: {
        type: "object",
        required: ["reason"],
        properties: {
          reason: { type: "string", enum: ["inappropriate", "spam", "copyright", "incorrect", "other"] },
          details: { type: "string", maxLength: 500 },
        },
      },
      Report: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          packId: { type: "string", format: "uuid" },
          packTitle: { type: "string" },
          packStatus: { type: "string" },
          packOwnerId: { type: "string" },
          reporterId: { type: "string", nullable: true },
          reason: { type: "string" },
          details: { type: "string" },
          status: { type: "string", enum: ["open", "resolved", "dismissed"] },
          createdAt: { type: "string", format: "date-time" },
          resolvedAt: { type: "string", format: "date-time", nullable: true },
        },
      },
    },
  },
  security: secured,
  paths: {
    "/health": { get: { summary: "Liveness and database check", security: [], responses: { 200: { description: "ok" }, 503: { description: "database down" } } } },
    "/api/content/packs": {
      get: {
        tags: ["Packs"],
        summary: "List packs the caller may see",
        parameters: [
          { name: "scope", in: "query", schema: { type: "string", enum: ["available", "mine", "public", "shared"], default: "available" } },
          { name: "q", in: "query", schema: { type: "string", maxLength: 80 }, description: "Text in title or description" },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50, default: 20 } },
          { name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
        ],
        responses: { 200: { description: "A page of packs", ...json("PackList") }, 400: err("Invalid query"), 401: common[401] },
      },
      post: {
        tags: ["Packs"],
        summary: "Create a pack",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/PackInput" } } } },
        responses: { 201: { description: "Created", ...json("Pack") }, 400: err("Validation failed"), 409: err("Pack limit reached"), ...common },
      },
    },
    "/api/content/packs/{id}": {
      parameters: [idParam("id")],
      get: { tags: ["Packs"], summary: "Get a pack with its questions", responses: { 200: { description: "The pack", ...json("Pack") }, 404: err("Not found, or not visible to you"), 401: common[401] } },
      put: {
        tags: ["Packs"],
        summary: "Update a pack (owner). `questions` replaces the whole list.",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/PackInput" } } } },
        responses: { 200: { description: "Updated", ...json("Pack") }, 400: err("Validation failed"), 404: err("Not found"), ...common },
      },
      delete: { tags: ["Packs"], summary: "Delete a pack (owner or admin)", responses: { 204: { description: "Deleted" }, 404: err("Not found"), ...common } },
    },
    "/api/content/packs/{id}/shares": {
      parameters: [idParam("id")],
      get: { tags: ["Sharing"], summary: "Users the pack is shared with (owner)", responses: { 200: { description: "User ids" }, ...common } },
      post: {
        tags: ["Sharing"],
        summary: "Share a pack with a user (owner)",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["userId"], properties: { userId: { type: "string" } } } } } },
        responses: { 201: { description: "Shared" }, 200: { description: "Was already shared" }, 409: err("Share limit reached"), ...common },
      },
    },
    "/api/content/packs/{id}/shares/{userId}": {
      parameters: [idParam("id"), { name: "userId", in: "path", required: true, schema: { type: "string" } }],
      delete: { tags: ["Sharing"], summary: "Stop sharing (owner)", responses: { 204: { description: "Removed" }, 404: err("Not shared with that user"), ...common } },
    },
    "/api/content/packs/{id}/report": {
      parameters: [idParam("id")],
      post: {
        tags: ["Moderation"],
        summary: "Report a pack. Three different open reports hide it until a moderator decides.",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ReportInput" } } } },
        responses: { 201: { description: "Report created" }, 409: err("You already reported this pack"), ...common },
      },
    },
    "/api/content/packs/{id}/unhide": {
      parameters: [idParam("id")],
      post: { tags: ["Moderation"], summary: "Show a hidden pack again (moderator, admin)", responses: { 200: { description: "Active again" }, 409: err("Not hidden"), ...common } },
    },
    "/api/content/reports": {
      get: {
        tags: ["Moderation"],
        summary: "Report queue (moderator, admin)",
        parameters: [{ name: "status", in: "query", schema: { type: "string", enum: ["open", "resolved", "dismissed"], default: "open" } }],
        responses: { 200: { description: "Reports" }, ...common },
      },
    },
    "/api/content/reports/{id}/resolve": {
      parameters: [idParam("id")],
      post: {
        tags: ["Moderation"],
        summary: "Dismiss, hide or delete (moderator, admin)",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["dismiss", "hide", "delete"] }, note: { type: "string", maxLength: 500 } } } } },
        },
        responses: { 200: { description: "Decision applied" }, 404: err("Report not found"), 409: err("Already handled"), ...common },
      },
    },
  },
} as const;
