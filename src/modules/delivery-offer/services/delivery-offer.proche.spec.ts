/**
 * Offre de livraison que le panier n'atteint pas encore (30/11), pour la
 * jauge du panier : « encore 1 500 F pour la livraison offerte ». Toutes les
 * conditions de l'offre sont remplies, sauf le minimum de commande. Données
 * fictives.
 */
import { DeliveryOfferType } from '@prisma/client';
import { DeliveryOfferService } from './delivery-offer.service';

const offre = (surcharge: Record<string, unknown> = {}) => ({
  id: 'offre-1',
  name: 'Livraison week-end',
  type: DeliveryOfferType.FREE_DELIVERY,
  value: 0,
  price_tiers: null,
  min_order_amount: 8000,
  channel: 'BOTH',
  restaurant_ids: [],
  target_standard: false,
  target_premium: false,
  target_gold: false,
  target_etudiant: false,
  dish_ids: [],
  category_ids: [],
  days_of_week: [],
  time_start: null,
  time_end: null,
  max_usage: null,
  max_usage_per_user: 0,
  usage_count: 0,
  ...surcharge,
});

function monter(offres: Record<string, unknown>[], plats: { id: string; category_id: string }[] = []) {
  const prisma = {
    deliveryOffer: { findMany: jest.fn(async () => offres) },
    deliveryOfferUsage: { count: jest.fn(async () => 0) },
    customer: { findUnique: jest.fn(async () => null) },
    dish: { findMany: jest.fn(async () => plats) },
  };
  return new DeliveryOfferService(prisma as never);
}

const panier = (orderAmount: number, surcharge: Record<string, unknown> = {}) =>
  ({ baseFee: 1000, restaurantId: 'restaurant-1', channel: 'APP' as const, orderAmount, ...surcharge }) as never;

describe('DeliveryOfferService.findOffers : offre proche', () => {
  it('panier sous le minimum : l’offre ne s’applique pas, elle est proche, avec ce qu’il manque', async () => {
    const { applicable, proche } = await monter([offre()]).findOffers(panier(6500));
    expect(applicable).toBeNull();
    expect(proche).toEqual(expect.objectContaining({ manque: 1500, newFee: 0, discount: 1000 }));
    expect(proche?.offer.id).toBe('offre-1');
  });

  it('minimum atteint : l’offre s’applique, plus rien de proche', async () => {
    const { applicable, proche } = await monter([offre()]).findOffers(panier(8000));
    expect(applicable).toEqual(expect.objectContaining({ newFee: 0 }));
    expect(proche).toBeNull();
  });

  it('`findApplicableOffer` rend la même offre qu’avant', async () => {
    expect(await monter([offre()]).findApplicableOffer(panier(6500))).toBeNull();
    expect((await monter([offre()]).findApplicableOffer(panier(9000)))?.newFee).toBe(0);
  });

  it('ce qu’il manque est arrondi au franc supérieur', async () => {
    const { proche } = await monter([offre({ min_order_amount: 8000 })]).findOffers(panier(7999.4));
    expect(proche?.manque).toBe(1);
  });

  it.each([
    ['d’un autre restaurant', { restaurant_ids: ['restaurant-2'] }, {}],
    ['d’un autre canal', {}, { channel: 'CALL_CENTER' }],
    ['réservée aux étudiants (client inconnu)', { target_etudiant: true }, {}],
    ['limitée à des menus absents du panier', { dish_ids: ['plat-absent'] }, { dishIds: ['plat-1'] }],
    ['épuisée', { max_usage: 5, usage_count: 5 }, {}],
  ])('offre %s : pas proche, le minimum n’est pas la seule condition qui manque', async (_nom, surchargeOffre, surchargePanier) => {
    const offres = (surchargePanier as { channel?: string }).channel
      ? [] // le canal est filtré par la lecture en base : l'offre n'est pas lue
      : [offre(surchargeOffre)];
    const service = monter(offres, [{ id: 'plat-1', category_id: 'categorie-1' }]);
    const { proche } = await service.findOffers(panier(6500, surchargePanier));
    expect(proche).toBeNull();
  });

  it('une offre proche qui ne ferait pas payer moins n’est pas rendue', async () => {
    const appliquee = offre({ id: 'gratuite', min_order_amount: 0 });
    const moinsBonne = offre({ id: 'moitie', type: DeliveryOfferType.PERCENTAGE, value: 50, min_order_amount: 9000 });
    const { applicable, proche } = await monter([appliquee, moinsBonne]).findOffers(panier(6500));
    expect(applicable?.offer.id).toBe('gratuite');
    expect(proche).toBeNull();
  });

  it('une remise déjà appliquée, une gratuité plus loin : la gratuité est proche', async () => {
    const moitie = offre({ id: 'moitie', type: DeliveryOfferType.PERCENTAGE, value: 50, min_order_amount: 0 });
    const gratuite = offre({ id: 'gratuite', min_order_amount: 10000 });
    const { applicable, proche } = await monter([moitie, gratuite]).findOffers(panier(6500));
    expect(applicable).toEqual(expect.objectContaining({ newFee: 500 }));
    expect(proche).toEqual(expect.objectContaining({ manque: 3500, newFee: 0 }));
  });

  it('plusieurs offres proches : celle qui demande le moins', async () => {
    const loin = offre({ id: 'loin', min_order_amount: 15000 });
    const pres = offre({ id: 'pres', type: DeliveryOfferType.PERCENTAGE, value: 50, min_order_amount: 7000 });
    const { proche } = await monter([loin, pres]).findOffers(panier(6500));
    expect(proche?.offer.id).toBe('pres');
    expect(proche?.manque).toBe(500);
  });

  it('prix imposé au-delà du dernier palier : l’offre ne dit rien, elle n’est pas proche', async () => {
    const paliers = offre({ type: DeliveryOfferType.FIXED_PRICE, price_tiers: [{ max_km: 3, price: 0 }] });
    const { proche } = await monter([paliers]).findOffers(panier(6500, { distanceKm: 5 }));
    expect(proche).toBeNull();
    const dedans = await monter([paliers]).findOffers(panier(6500, { distanceKm: 2 }));
    expect(dedans.proche).toEqual(expect.objectContaining({ manque: 1500, newFee: 0 }));
  });
});
