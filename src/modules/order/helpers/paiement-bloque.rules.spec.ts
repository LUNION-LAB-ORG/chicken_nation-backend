/**
 * PAIEMENT EN LIGNE BLOQUÉ (30/11) : le même panier n'est enregistré qu'une
 * fois, pendant une demi-heure. Données fictives.
 */
import { EntityStatus, OrderChannel, OrderStatus, OrderType, PaymentMethod } from '@prisma/client';
import { correspond } from '../relance/relance.base-simulee-spec';
import { estBrouillon } from './brouillons.rules';
import {
  MEME_PANIER_MINUTES,
  cleAdresse,
  dejaEnregistre,
  paniersRecentsWhere,
  signaturePanier,
} from './paiement-bloque.rules';

const CLIENT = '44444444-4444-4444-8444-444444444444';
const RESTAURANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RESTAURANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MAINTENANT = new Date('2026-11-30T14:00:00.000Z');
const ilYA = (minutes: number) => new Date(MAINTENANT.getTime() - minutes * 60_000);

const MAISON = JSON.stringify({ title: 'Maison', address: 'Rue des Jardins', latitude: 5.35, longitude: -3.98 });

describe('signaturePanier', () => {
  it('ni l’ordre ni le découpage en lignes ne comptent', () => {
    const a = signaturePanier([
      { dish_id: 'tenders', quantity: 2 },
      { dish_id: 'frites', quantity: 1 },
    ]);
    const b = signaturePanier([
      { dish_id: 'frites', quantity: 1 },
      { dish_id: 'tenders', quantity: 1 },
      { dish_id: 'tenders', quantity: 1 },
    ]);
    expect(a).toBe(b);
  });

  it('une quantité ou un plat de plus : un autre panier', () => {
    const base = signaturePanier([{ dish_id: 'tenders', quantity: 1 }]);
    expect(signaturePanier([{ dish_id: 'tenders', quantity: 2 }])).not.toBe(base);
    expect(signaturePanier([{ dish_id: 'tenders', quantity: 1 }, { dish_id: 'frites', quantity: 1 }])).not.toBe(base);
    expect(signaturePanier([])).not.toBe(base);
  });

  it('quantité absente ou illisible : comptée pour une', () => {
    expect(signaturePanier([{ dish_id: 'tenders' }])).toBe(signaturePanier([{ dish_id: 'tenders', quantity: 1 }]));
    expect(signaturePanier([{ dish_id: 'tenders', quantity: null }])).toBe(signaturePanier([{ dish_id: 'tenders', quantity: 1 }]));
  });
});

describe('cleAdresse', () => {
  it('même point, même texte : même lieu, quel que soit le nom donné à l’adresse', () => {
    const bureau = JSON.stringify({ title: 'Chez moi', address: 'Rue des Jardins', latitude: 5.35, longitude: -3.98, note: '' });
    expect(cleAdresse(bureau)).toBe(cleAdresse(MAISON));
    // En base, l'adresse peut être relue en objet.
    expect(cleAdresse(JSON.parse(MAISON))).toBe(cleAdresse(MAISON));
  });

  it('un autre point : un autre lieu', () => {
    const ailleurs = JSON.stringify({ title: 'Maison', address: 'Rue des Jardins', latitude: 5.36, longitude: -3.98 });
    expect(cleAdresse(ailleurs)).not.toBe(cleAdresse(MAISON));
  });

  it('adresse illisible ou absente : ne lève pas', () => {
    expect(cleAdresse('Rue des Jardins')).toBe('Rue des Jardins');
    expect(cleAdresse(undefined)).toBe('');
    expect(cleAdresse(null)).toBe('');
  });
});

describe('paniersRecentsWhere', () => {
  const panier = (surcharge: Record<string, unknown> = {}) => ({
    customer_id: CLIENT,
    channel: OrderChannel.APP,
    type: OrderType.PICKUP,
    restaurant_id: RESTAURANT_A,
    auto: true,
    status: OrderStatus.PENDING,
    paied: false,
    payment_method: PaymentMethod.ONLINE,
    entity_status: EntityStatus.ACTIVE,
    created_at: ilYA(5),
    ...surcharge,
  });
  const where = (surcharge: Partial<Parameters<typeof paniersRecentsWhere>[0]> = {}) =>
    paniersRecentsWhere({
      customer_id: CLIENT,
      canal: OrderChannel.APP,
      type: OrderType.PICKUP,
      restaurant_id: RESTAURANT_A,
      maintenant: MAINTENANT,
      ...surcharge,
    });

  it('retient le panier non payé récent du même client, même canal, même type, même restaurant', () => {
    expect(correspond(panier(), where())).toBe(true);
  });

  it('ce qu’il retient est un brouillon : il sonne dans « À relancer »', () => {
    expect(estBrouillon(panier())).toBe(true);
  });

  it.each([
    ['un autre client', { customer_id: '55555555-5555-4555-8555-555555555555' }],
    ['le site', { channel: OrderChannel.WEB }],
    ['une livraison', { type: OrderType.DELIVERY }],
    ['un autre restaurant', { restaurant_id: RESTAURANT_B }],
    ['une commande payée', { paied: true }],
    ['une commande reprise au téléphone', { auto: false }],
    ['une commande acceptée', { status: OrderStatus.ACCEPTED }],
    ['une commande annulée', { status: OrderStatus.CANCELLED }],
    ['une commande supprimée', { entity_status: EntityStatus.DELETED }],
    ['une commande à payer à la réception', { payment_method: PaymentMethod.OFFLINE }],
    ['un panier trop ancien', { created_at: ilYA(MEME_PANIER_MINUTES + 1) }],
  ])('écarte %s', (_nom, surcharge) => {
    expect(correspond(panier(surcharge), where())).toBe(false);
  });

  it('livraison : le restaurant est affecté par le serveur, il n’est pas comparé', () => {
    const livraison = where({ type: OrderType.DELIVERY, restaurant_id: undefined });
    expect(correspond(panier({ type: OrderType.DELIVERY, restaurant_id: RESTAURANT_B }), livraison)).toBe(true);
  });
});

describe('dejaEnregistre', () => {
  const lignes = [{ dish_id: 'tenders', quantity: 1 }];
  const enBase = (surcharge: Record<string, unknown> = {}) => ({
    id: 'commande-1',
    address: MAISON,
    order_items: [{ dish_id: 'tenders', quantity: 1 }],
    relance: null,
    ...surcharge,
  });

  it('même panier : trouvé', () => {
    expect(dejaEnregistre({ type: OrderType.PICKUP, lignes }, [enBase()])?.id).toBe('commande-1');
  });

  it('panier changé : pas trouvé, il sera enregistré', () => {
    const autre = [{ dish_id: 'tenders', quantity: 2 }];
    expect(dejaEnregistre({ type: OrderType.PICKUP, lignes: autre }, [enBase()])).toBeNull();
  });

  it('panier ignoré par le centre d’appels : pas trouvé, le nouvel essai sonnera', () => {
    const ignore = enBase({ relance: { ignore_le: ilYA(2) } });
    expect(dejaEnregistre({ type: OrderType.PICKUP, lignes }, [ignore])).toBeNull();
    // Suivi par la relance sans être ignoré : c'est bien le même panier.
    expect(dejaEnregistre({ type: OrderType.PICKUP, lignes }, [enBase({ relance: { ignore_le: null } })])).not.toBeNull();
  });

  it('livraison : la même adresse seulement', () => {
    const ailleurs = JSON.stringify({ title: 'Bureau', address: 'Avenue du Port', latitude: 5.3, longitude: -4.01 });
    expect(dejaEnregistre({ type: OrderType.DELIVERY, lignes, adresse: MAISON }, [enBase()])).not.toBeNull();
    expect(dejaEnregistre({ type: OrderType.DELIVERY, lignes, adresse: ailleurs }, [enBase()])).toBeNull();
  });

  it('retrait : l’adresse du client ne compte pas', () => {
    const ailleurs = JSON.stringify({ title: 'Bureau', address: 'Avenue du Port', latitude: 5.3, longitude: -4.01 });
    expect(dejaEnregistre({ type: OrderType.PICKUP, lignes, adresse: ailleurs }, [enBase()])).not.toBeNull();
  });

  it('aucun panier récent : rien', () => {
    expect(dejaEnregistre({ type: OrderType.PICKUP, lignes }, [])).toBeNull();
  });
});
