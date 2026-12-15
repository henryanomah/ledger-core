import express, { Router } from "express";
import type Stripe from "stripe";
import { recordStripeWebhook } from "../../config/metrics.ts";
import type { AppDatabase } from "../../db/client.ts";
import { processStripeWebhookEvent } from "./service.ts";

export interface CreateStripeWebhookRouterOptions {
  db: AppDatabase;
  stripe: Stripe;
  webhookSecret: string;
}

/**
 * Mounts Stripe webhook endpoint with raw-body preservation and HMAC signature verification.
 */
export function createStripeWebhookRouter({
  db,
  stripe,
  webhookSecret
}: CreateStripeWebhookRouterOptions): Router {
  const router = Router();

  router.post("/", express.raw({ type: "application/json" }), async (req, res, next) => {
    const signature = req.header("stripe-signature");
    if (!signature || !Buffer.isBuffer(req.body)) {
      res.status(400).json({ error: "Missing stripe-signature or raw body" });
      return;
    }

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
    } catch {
      recordStripeWebhook("unknown", "invalid_signature");
      res.status(400).json({ error: "Invalid Stripe webhook signature" });
      return;
    }

    try {
      const { duplicate } = await processStripeWebhookEvent({ db, event });
      recordStripeWebhook(event.type, duplicate ? "duplicate" : "processed");
      res.status(200).json({ received: true, duplicate });
    } catch (error) {
      recordStripeWebhook(event.type, "error");
      next(error);
    }
  });

  return router;
}
