/**
 * Fin d'un plat en promotion (30/11). Données fictives ; la tâche est rejouée
 * contre une petite base en mémoire qui ÉVALUE le `where` reçu.
 */
import { BadRequestException } from '@nestjs/common';
import { correspond } from 'src/modules/order/relance/relance.base-simulee-spec';
import { DishPromotionTask } from '../tasks/dish-promotion.task';
import { FIN_DE_PROMOTION, finDePromotionEnregistree, promotionsFiniesWhere } from './promotion-plat.rules';

const MAINTENANT = new Date('2026-11-30T12:00:00.000Z');
const dans = (minutes: number) => new Date(MAINTENANT.getTime() + minutes * 60_000);

describe('finDePromotionEnregistree', () => {
  it('date à venir sur un plat en promotion : gardée', () => {
    expect(finDePromotionEnregistree({ is_promotion: true, promotion_ends_at: dans(60) }, MAINTENANT)).toEqual({
      promotion_ends_at: dans(60),
    });
  });

  it('plat sorti de promotion : la date est effacée, quelle qu’elle soit', () => {
    expect(finDePromotionEnregistree({ is_promotion: false, promotion_ends_at: dans(60) }, MAINTENANT)).toEqual({
      promotion_ends_at: null,
    });
    expect(finDePromotionEnregistree({ is_promotion: false }, MAINTENANT)).toEqual({ promotion_ends_at: null });
  });

  it('champ vidé : pas de fin ; champ absent : rien ne change', () => {
    expect(finDePromotionEnregistree({ is_promotion: true, promotion_ends_at: null }, MAINTENANT)).toEqual({
      promotion_ends_at: null,
    });
    expect(finDePromotionEnregistree({ is_promotion: true }, MAINTENANT)).toEqual({});
    expect(finDePromotionEnregistree({}, MAINTENANT)).toEqual({});
  });

  it('date déjà passée : refusée', () => {
    expect(() => finDePromotionEnregistree({ is_promotion: true, promotion_ends_at: dans(-1) }, MAINTENANT)).toThrow(
      BadRequestException,
    );
    expect(() => finDePromotionEnregistree({ is_promotion: true, promotion_ends_at: MAINTENANT }, MAINTENANT)).toThrow(
      'La fin de la promotion est déjà passée.',
    );
  });
});

describe('DishPromotionTask', () => {
  function monter(plats: Record<string, unknown>[]) {
    const prisma = {
      dish: {
        updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          const touches = plats.filter((p) => correspond(p, where));
          for (const plat of touches) Object.assign(plat, data);
          return { count: touches.length };
        }),
      },
    };
    return { prisma, tache: new DishPromotionTask(prisma as never) };
  }

  it('la promotion finie s’arrête ; le prix réduit reste en mémoire, sans s’appliquer', async () => {
    const plats = [
      { id: 'finie', is_promotion: true, promotion_price: 3000, promotion_ends_at: dans(-1) },
      { id: 'a-l-heure', is_promotion: true, promotion_price: 3000, promotion_ends_at: MAINTENANT },
      { id: 'en-cours', is_promotion: true, promotion_price: 3000, promotion_ends_at: dans(30) },
      { id: 'sans-fin', is_promotion: true, promotion_price: 3000, promotion_ends_at: null },
      { id: 'hors-promotion', is_promotion: false, promotion_price: 0, promotion_ends_at: null },
    ];
    const { tache } = monter(plats);

    expect(await tache.passage(MAINTENANT)).toBe(2);
    expect(plats.map((p) => [p.id, p.is_promotion])).toEqual([
      ['finie', false],
      ['a-l-heure', false],
      ['en-cours', true],
      ['sans-fin', true],
      ['hors-promotion', false],
    ]);
    expect(plats[0]).toEqual(expect.objectContaining({ promotion_price: 3000, promotion_ends_at: null }));
  });

  it('second passage : plus rien à faire', async () => {
    const plats = [{ id: 'finie', is_promotion: true, promotion_price: 3000, promotion_ends_at: dans(-1) }];
    const { tache } = monter(plats);
    expect(await tache.passage(MAINTENANT)).toBe(1);
    expect(await tache.passage(MAINTENANT)).toBe(0);
  });

  it('écrit seulement la fin de promotion, sur les seuls plats arrivés à terme', async () => {
    const { tache, prisma } = monter([]);
    await tache.passage(MAINTENANT);
    expect(prisma.dish.updateMany).toHaveBeenCalledWith({ where: promotionsFiniesWhere(MAINTENANT), data: FIN_DE_PROMOTION });
  });

  it('base injoignable : le passage ne lève pas', async () => {
    const tache = new DishPromotionTask({ dish: { updateMany: jest.fn().mockRejectedValue(new Error('base coupée')) } } as never);
    expect(await tache.terminer()).toBe(0);
  });
});
