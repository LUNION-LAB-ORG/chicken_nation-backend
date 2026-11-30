-- Vitrine « À la une » (30/11) : la nouveauté devient une MISE EN AVANT. Elle
-- désigne une offre qui existe (code promo public, offre de livraison, plats
-- en promotion, jeu) ou aucune, et dit où s'afficher (bannière, bloc « Offres
-- du moment », bandeau à compte à rebours, fenêtre à l'ouverture, pastille).
--
-- Tout est additif. Les nouveautés existantes restent des bannières d'accueil
-- sans offre ; aucun code promo existant ne devient public. Rejouable.

DO $$ BEGIN
  CREATE TYPE "NewsOfferType" AS ENUM ('NONE', 'PROMO_CODE', 'DELIVERY_OFFER', 'DISH_PROMOTIONS', 'GAME');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "NewsPlacement" AS ENUM ('BANNER', 'OFFERS_BLOCK', 'COUNTDOWN_BAR', 'OPENING_POPUP', 'DISH_BADGE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "offerType" "NewsOfferType" NOT NULL DEFAULT 'NONE';
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "promoCodeId" UUID;
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "deliveryOfferId" UUID;
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "placements" "NewsPlacement"[] DEFAULT ARRAY['BANNER']::"NewsPlacement"[];
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "buttonLabel" TEXT;
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "startsAt" TIMESTAMP(3);
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "endsAt" TIMESTAMP(3);
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "audiences" "DishAudience"[] DEFAULT ARRAY[]::"DishAudience"[];
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "illustrationUrl" TEXT;
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "popupImageUrl" TEXT;
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "backgroundColor" TEXT;
ALTER TABLE "News" ADD COLUMN IF NOT EXISTS "textColor" TEXT;

DO $$ BEGIN
  ALTER TABLE "News" ADD CONSTRAINT "News_promoCodeId_fkey"
    FOREIGN KEY ("promoCodeId") REFERENCES "PromoCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "News" ADD CONSTRAINT "News_deliveryOfferId_fkey"
    FOREIGN KEY ("deliveryOfferId") REFERENCES "DeliveryOffer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "News_promoCodeId_idx" ON "News"("promoCodeId");
CREATE INDEX IF NOT EXISTS "News_deliveryOfferId_idx" ON "News"("deliveryOfferId");

ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "is_public" BOOLEAN NOT NULL DEFAULT false;
