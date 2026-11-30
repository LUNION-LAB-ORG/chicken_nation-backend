-- Fin d'un plat en promotion (30/11, vitrine « À la une ») : une date
-- facultative. À cette heure, une tâche remet `is_promotion` à faux et le
-- plat revient à son prix habituel ; d'ici là, la pastille du plat peut
-- afficher le temps restant.
--
-- Additif : aucun plat existant ne reçoit de date, rien ne change pour eux.
-- Rejouable.
ALTER TABLE "Dish" ADD COLUMN IF NOT EXISTS "promotion_ends_at" TIMESTAMP(6);
CREATE INDEX IF NOT EXISTS "Dish_is_promotion_promotion_ends_at_idx" ON "Dish"("is_promotion", "promotion_ends_at");
