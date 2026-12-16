import { OpenAPIRegistry, extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

extendZodWithOpenApi(z);

export interface OpenApiDocsContext {
  registry: OpenAPIRegistry;
  userAuth: Array<{ bearerAuth: string[] } | { sessionCookie: string[] }>;
  uuidParam: (description: string) => z.ZodObject<{ id: z.ZodString }>;
  IdempotencyHeaderSchema: z.ZodObject<{ "idempotency-key": z.ZodString }>;
  errorResponse: (
    description: string,
    example?: string
  ) => {
    description: string;
    content: { "application/json": { schema: z.ZodObject<{ error: z.ZodString }> } };
  };
}

/**
 * Creates the shared OpenAPI registry, security schemes, and reusable schema helpers.
 */
export function createOpenApiDocsContext(): OpenApiDocsContext {
  const registry = new OpenAPIRegistry();

  registry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
    description: "Better Auth Bearer token passed in the Authorization header."
  });

  registry.registerComponent("securitySchemes", "sessionCookie", {
    type: "apiKey",
    in: "cookie",
    name: "better-auth.session_token",
    description: "Better Auth HTTP-only session cookie set on sign-in or sign-up."
  });

  const ErrorResponseSchema = registry.register(
    "ErrorResponse",
    z.object({
      error: z.string().openapi({ example: "Invalid request payload" })
    })
  );

  const uuidParam = (description: string) =>
    z.object({
      id: z.string().uuid().openapi({
        description,
        example: "550e8400-e29b-41d4-a716-446655440000"
      })
    });

  const IdempotencyHeaderSchema = z.object({
    "idempotency-key": z.string().min(1).openapi({
      description:
        "Unique client-generated key to guarantee at-most-once execution. Replaying the same key with the same payload returns the stored response; reusing it with a different payload returns 422.",
      example: "req-9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
    })
  });

  return {
    registry,
    userAuth: [{ bearerAuth: [] }, { sessionCookie: [] }],
    uuidParam,
    IdempotencyHeaderSchema,
    errorResponse: (description: string, example?: string) => ({
      description,
      content: {
        "application/json": {
          schema: example
            ? z.object({ error: z.string().openapi({ example }) })
            : ErrorResponseSchema
        }
      }
    })
  };
}
