import { z } from "zod";
import type { OpenApiDocsContext } from "../docs/shared.ts";
import { createDepositSchema } from "./validation.ts";

/**
 * Registers deposit initiation, lookup, and Stripe webhook endpoints on the OpenAPI registry.
 */
export function registerDepositDocs({
  registry,
  userAuth,
  uuidParam,
  IdempotencyHeaderSchema,
  errorResponse
}: OpenApiDocsContext): void {
  const DepositDtoSchema = registry.register(
    "Deposit",
    z.object({
      depositId: z.string().uuid(),
      walletId: z.string().uuid(),
      amountCents: z.number().int().positive().openapi({ example: 10000 }),
      currency: z.string().openapi({ example: "USD" }),
      status: z.enum(["pending", "succeeded", "failed"]),
      provider: z.string().openapi({ example: "stripe" }),
      providerReference: z.string().nullable().openapi({ example: "pi_3Qx1ExampleSecret" }),
      journalTransactionId: z.string().uuid().nullable(),
      failureReason: z.string().nullable()
    })
  );

  const StripeWebhookEventSchema = z.object({
    id: z.string().openapi({ example: "evt_3Qx1ExampleEventId" }),
    type: z.string().openapi({ example: "payment_intent.succeeded" }),
    data: z.object({
      object: z.object({
        id: z.string().openapi({ example: "pi_3Qx1ExamplePaymentIntent" }),
        amount: z.number().int().positive().openapi({ example: 10000 }),
        currency: z.string().openapi({ example: "usd" }),
        metadata: z.object({
          depositId: z.string().uuid().openapi({ example: "550e8400-e29b-41d4-a716-446655440000" })
        })
      })
    })
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/deposits",
    tags: ["Deposits"],
    summary: "Initiate a deposit into the authenticated user's wallet",
    description:
      "Requires an `Idempotency-Key` header. Creates a pending deposit and Stripe PaymentIntent; copy the returned `depositId` to poll `GET /api/v1/deposits/{id}`. Funds are credited when the corresponding Stripe webhook settles.",
    security: userAuth,
    request: {
      headers: IdempotencyHeaderSchema,
      body: { content: { "application/json": { schema: createDepositSchema } } }
    },
    responses: {
      201: {
        description: "Deposit initiated (or replayed idempotently)",
        content: { "application/json": { schema: DepositDtoSchema } }
      },
      400: errorResponse("Missing Idempotency-Key or invalid payload", "Idempotency-Key header is required"),
      401: errorResponse("Unauthorized", "Unauthorized"),
      409: errorResponse(
        "Wallet inactive or request with Idempotency-Key in flight",
        "A request with this Idempotency-Key is currently in progress"
      ),
      422: errorResponse(
        "Idempotency-Key reused with a different payload",
        "Idempotency-Key already used with a different request payload"
      ),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/deposits/{id}",
    tags: ["Deposits"],
    summary: "Get deposit status by ID",
    description:
      "Fetches the current status of a deposit owned by the authenticated user. Pass the `depositId` returned by `POST /api/v1/deposits` as `{id}`.",
    security: userAuth,
    request: {
      params: uuidParam("Deposit UUID (`depositId`) returned by `POST /api/v1/deposits`.")
    },
    responses: {
      200: {
        description: "Deposit details",
        content: { "application/json": { schema: DepositDtoSchema } }
      },
      400: errorResponse("Invalid deposit ID", "Invalid uuid"),
      401: errorResponse("Unauthorized", "Unauthorized"),
      403: errorResponse("Forbidden (deposit belongs to another user)", "You do not have access to this deposit"),
      404: errorResponse("Deposit not found", "Deposit 550e8400-e29b-41d4-a716-446655440000 not found"),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/webhooks/stripe",
    tags: ["Deposits"],
    summary: "Handle Stripe webhook events (HMAC signature verified)",
    description:
      "Intended for Stripe webhook delivery or local testing via `stripe listen --forward-to localhost:3000/api/v1/webhooks/stripe`. Requires a valid HMAC-SHA256 `stripe-signature` header (`t=<timestamp>,v1=<hex>`) computed over the exact raw JSON body using `STRIPE_WEBHOOK_SECRET`; safely deduplicates replayed events.",
    request: {
      headers: z.object({
        "stripe-signature": z.string().openapi({
          description: "Stripe HMAC-SHA256 webhook signature header (`t=...,v1=...`).",
          example: "t=1700000000,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd"
        })
      }),
      body: {
        content: {
          "application/json": {
            schema: StripeWebhookEventSchema
          }
        }
      }
    },
    responses: {
      200: {
        description: "Webhook processed or safely deduplicated",
        content: {
          "application/json": {
            schema: z.object({ received: z.literal(true), duplicate: z.boolean() })
          }
        }
      },
      400: errorResponse("Missing or invalid stripe-signature", "Invalid Stripe webhook signature")
    }
  });
}
