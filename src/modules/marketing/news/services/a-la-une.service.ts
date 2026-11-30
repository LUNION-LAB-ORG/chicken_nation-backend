import { Injectable, NotFoundException } from '@nestjs/common';
import { ComboGameStatus, Customer, DishAudience, EntityStatus, NewsOfferType, NewsPlacement, Prisma } from '@prisma/client';
import { PrismaService } from 'src/database/services/prisma.service';
import { customerAudiences } from 'src/modules/menu/utils/dish-audience.util';
import { PLAT_EN_PROMOTION } from 'src/modules/menu/utils/vitrine-promotions.util';
import { ContexteVitrine, MiseEnAvant, NouveauteLue, composerVitrine, versMiseEnAvant } from '../a-la-une.rules';

/** Ce que la vitrine lit d'une nouveauté : son offre, avec les plats et catégories d'un code promo. */
export const NOUVEAUTE_VITRINE_INCLUDE = {
  promoCode: {
    include: {
      promo_code_targeted_dishes: { select: { dish_id: true } },
      promo_code_targeted_categories: { select: { category_id: true } },
    },
  },
  deliveryOffer: true,
} satisfies Prisma.NewsInclude;

type ClientVitrine = Pick<Customer, 'id' | 'profile_type' | 'loyalty_level'>;

interface EtatVitrine {
  nouveautes: NouveauteLue[];
  platsEnPromotion: boolean;
  jeu: ContexteVitrine['jeu'];
}

/** Durée de vie de la lecture en mémoire : l'accueil de chaque appli la demande. */
const DUREE_CACHE_MS = 15_000;

/**
 * VITRINE « À LA UNE » (30/11) : lit les nouveautés publiées et leurs offres,
 * puis laisse `a-la-une.rules.ts` décider de ce qui se montre, à qui, et
 * jusqu'à quand. Une seule lecture pour l'appli, le site et le back-office.
 */
@Injectable()
export class ALaUneService {
  private enCache: { etat: EtatVitrine; expire: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** À appeler après toute écriture d'une nouveauté. */
  invalider(): void {
    this.enCache = null;
  }

  private async etat(maintenant: Date): Promise<EtatVitrine> {
    if (this.enCache && this.enCache.expire > Date.now()) return this.enCache.etat;

    const nouveautes = await this.prisma.news.findMany({
      where: { isActive: true },
      include: NOUVEAUTE_VITRINE_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    const annonce = (type: NewsOfferType) => nouveautes.some((n) => n.offerType === type);

    const [plats, jeu] = await Promise.all([
      annonce(NewsOfferType.DISH_PROMOTIONS)
        ? this.prisma.dish.count({ where: { ...PLAT_EN_PROMOTION, entity_status: EntityStatus.ACTIVE } })
        : 0,
      annonce(NewsOfferType.GAME)
        ? this.prisma.comboGame.findFirst({
            where: {
              status: { in: [ComboGameStatus.SCHEDULED, ComboGameStatus.OPEN] },
              starts_at: { lte: maintenant },
              ends_at: { gt: maintenant },
            },
            orderBy: { ends_at: 'asc' },
            select: { id: true, title: true, ends_at: true },
          })
        : null,
    ]);

    const etat: EtatVitrine = { nouveautes, platsEnPromotion: plats > 0, jeu };
    this.enCache = { etat, expire: Date.now() + DUREE_CACHE_MS };
    return etat;
  }

  /** Codes promo que ce client a déjà utilisés autant de fois qu'il le peut. */
  private async codesEpuises(client: ClientVitrine, nouveautes: NouveauteLue[]): Promise<Set<string>> {
    const limites = new Map<string, number>();
    for (const n of nouveautes) {
      const code = n.promoCode;
      if (n.offerType === NewsOfferType.PROMO_CODE && code?.max_usage_per_user) {
        limites.set(code.id, code.max_usage_per_user);
      }
    }
    if (limites.size === 0) return new Set();
    const usages = await this.prisma.promoCodeUsage.groupBy({
      by: ['promo_code_id'],
      where: { customer_id: client.id, promo_code_id: { in: [...limites.keys()] } },
      _count: { _all: true },
    });
    return new Set(
      usages.filter((u) => u._count._all >= (limites.get(u.promo_code_id) ?? Infinity)).map((u) => u.promo_code_id),
    );
  }

  private async contexte(
    client: ClientVitrine | null | undefined,
    maintenant: Date,
  ): Promise<{ etat: EtatVitrine; ctx: ContexteVitrine }> {
    const etat = await this.etat(maintenant);
    return {
      etat,
      ctx: {
        maintenant,
        audiences: customerAudiences(client ?? null),
        codesEpuises: client ? await this.codesEpuises(client, etat.nouveautes) : undefined,
        platsEnPromotion: etat.platsEnPromotion,
        jeu: etat.jeu,
      },
    };
  }

  /** Ce que l'appli et le site affichent à ce client (ou à un invité). */
  async vitrine(client?: ClientVitrine | null, maintenant = new Date()): Promise<MiseEnAvant[]> {
    const { etat, ctx } = await this.contexte(client, maintenant);
    return composerVitrine(etat.nouveautes, ctx);
  }

  /** Une mise en avant, pour la page de l'offre. 404 si elle n'est plus à montrer. */
  async une(id: string, client?: ClientVitrine | null, maintenant = new Date()): Promise<MiseEnAvant> {
    const { etat, ctx } = await this.contexte(client, maintenant);
    const nouveaute = etat.nouveautes.find((n) => n.id === id);
    const mise = nouveaute ? versMiseEnAvant(nouveaute, ctx) : null;
    if (!mise) throw new NotFoundException("Cette offre n'est plus disponible.");
    return mise;
  }

  /**
   * Les bannières d'accueil pour les applis déjà installées (ancienne route
   * `GET /marketing/news`, sans client) : les nouveautés publiées, à
   * l'affiche à cet instant pour un invité, qui s'affichent en bannière.
   */
  async bannieres(maintenant = new Date()): Promise<NouveauteLue[]> {
    const { etat, ctx } = await this.contexte(null, maintenant);
    return etat.nouveautes.filter(
      (n) => n.placements.includes(NewsPlacement.BANNER) && versMiseEnAvant(n, ctx) !== null,
    );
  }

  /**
   * Pour le back-office : la nouveauté est-elle à l'affiche, et jusqu'à quand ?
   * Lue sans tenir compte de la cible (toutes les audiences), pour dire ce que
   * voient ses bénéficiaires.
   */
  async affichage(nouveautes: NouveauteLue[], maintenant = new Date()): Promise<Map<string, MiseEnAvant | null>> {
    const etat = await this.etat(maintenant);
    const ctx: ContexteVitrine = {
      maintenant,
      audiences: Object.values(DishAudience),
      platsEnPromotion: etat.platsEnPromotion || (await this.platsEnPromotion()),
      jeu: etat.jeu ?? (await this.jeuOuvert(maintenant)),
    };
    return new Map(nouveautes.map((n) => [n.id, versMiseEnAvant(n, ctx)]));
  }

  async platsEnPromotion(): Promise<boolean> {
    return (await this.prisma.dish.count({ where: { ...PLAT_EN_PROMOTION, entity_status: EntityStatus.ACTIVE } })) > 0;
  }

  async jeuOuvert(maintenant = new Date()): Promise<ContexteVitrine['jeu']> {
    return this.prisma.comboGame.findFirst({
      where: {
        status: { in: [ComboGameStatus.SCHEDULED, ComboGameStatus.OPEN] },
        starts_at: { lte: maintenant },
        ends_at: { gt: maintenant },
      },
      orderBy: { ends_at: 'asc' },
      select: { id: true, title: true, ends_at: true },
    });
  }
}
