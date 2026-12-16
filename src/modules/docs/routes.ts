import { Scalar } from "@scalar/express-api-reference";
import { Router } from "express";
import helmet from "helmet";
import { buildOpenApiSpec } from "./openapi.ts";

/**
 * Mounts the OpenAPI 3.1 JSON specification and interactive Scalar API reference UI.
 */
export function createDocsRouter(): Router {
  const router = Router();
  const openApiSpec = buildOpenApiSpec();

  router.get("/openapi.json", (_req, res) => {
    res.status(200).json(openApiSpec);
  });

  router.use(
    "/docs",
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
          styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net", "https://fonts.googleapis.com"],
          fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"]
        }
      }
    }),
    Scalar({
      url: "/api/v1/openapi.json"
    })
  );

  return router;
}
