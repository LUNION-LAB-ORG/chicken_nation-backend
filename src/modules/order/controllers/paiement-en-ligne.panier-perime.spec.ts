/**
 * Lancement d'un paiement Paystack pour un panier d'un autre jour : refusé
 * avant tout appel à Paystack (voir panier-perime.rules.ts).
 *
 * Cas réel : ORD-260927-81402, panier du 27/09 à 4 500 F payé le 16/12 alors
 * que la carte affichait 6 500 F.
 */

import { BadRequestException } from '@nestjs/common';
import { OrderStatus, PaymentMethod } from '@prisma/client';
import type { Request } from 'express';
import { PaiementEnLigneController } from './paiement-en-ligne.controller';

const CLIENT = 'client-1';
const COMMANDE = '6f1d3c2a-5b4e-4f7a-9c8d-1e2f3a4b5c6d';

function monter(commande: Record<string, unknown>) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue({
        id: COMMANDE,
        reference: 'ORD-260927-81402',
        amount: 5550,
        restaurant_id: 'resto-1',
        customer_id: CLIENT,
        email: null,
        status: OrderStatus.PENDING,
        paied: false,
        payment_method: PaymentMethod.ONLINE,
        entity_status: 'ACTIVE',
        channel: null,
        submitted_at: null,
        customer: { email: null },
        ...commande,
      }),
    },
    tentativePaiement: { count: jest.fn().mockResolvedValue(0) },
  };
  const paiementEnLigne = {
    // Réponse volontairement négative : elle prouve que la commande a passé
    // tous les contrôles qui la précèdent, sans aller jusqu'à Paystack.
    disponibilite: jest.fn().mockResolvedValue({ disponible: false, message: 'arrêt du test' }),
  };
  const paystack = { initialiser: jest.fn() };
  const controleur = new PaiementEnLigneController(
    prisma as never,
    paiementEnLigne as never,
    paystack as never,
    {} as never,
  );
  const req = { user: { id: CLIENT }, headers: {} } as unknown as Request;
  return { controleur, req, paiementEnLigne, paystack };
}

async function erreur(promesse: Promise<unknown>): Promise<BadRequestException> {
  try {
    await promesse;
  } catch (e) {
    return e as BadRequestException;
  }
  throw new Error('La requête aurait dû être refusée.');
}

describe('Paystack : panier impayé d un autre jour', () => {
  it('refuse le paiement du panier du 27/09 et dit au client de refaire sa commande', async () => {
    const { controleur, req, paiementEnLigne, paystack } = monter({
      created_at: new Date('2026-09-27T12:36:00Z'),
    });

    const e = await erreur(controleur.initialiser(req, { order_id: COMMANDE }));

    expect(e).toBeInstanceOf(BadRequestException);
    expect(e.getResponse()).toEqual({
      message: 'Cette commande date du 27/09 : les prix ont pu changer. Refaites-la depuis le menu.',
      code: 'PANIER_PERIME',
    });
    expect(paiementEnLigne.disponibilite).not.toHaveBeenCalled();
    expect(paystack.initialiser).not.toHaveBeenCalled();
  });

  it('juge le panier à sa date de préparation, pas à une date réalignée', async () => {
    const { controleur, req, paiementEnLigne } = monter({
      created_at: new Date(),
      submitted_at: new Date('2026-09-27T12:36:00Z'),
    });

    const e = await erreur(controleur.initialiser(req, { order_id: COMMANDE }));

    expect((e.getResponse() as { code?: string }).code).toBe('PANIER_PERIME');
    expect(paiementEnLigne.disponibilite).not.toHaveBeenCalled();
  });

  it('laisse passer un panier préparé aujourd hui', async () => {
    const { controleur, req, paiementEnLigne } = monter({ created_at: new Date() });

    const e = await erreur(controleur.initialiser(req, { order_id: COMMANDE }));

    expect(e.message).toBe('arrêt du test');
    expect(paiementEnLigne.disponibilite).toHaveBeenCalledTimes(1);
  });
});
