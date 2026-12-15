CREATE TABLE "stripe_webhook_events" (
	"event_id" text PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"payment_intent_id" text,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
