-- Official EKATTE codes on locations imported from the national register
-- (Admin -> Taxonomies -> Import Bulgarian towns), so re-imports are idempotent.
ALTER TABLE "locations" ADD COLUMN "ekatte" text;--> statement-breakpoint
CREATE UNIQUE INDEX "locations_ekatte_key" ON "locations" USING btree ("ekatte") WHERE "locations"."ekatte" is not null;