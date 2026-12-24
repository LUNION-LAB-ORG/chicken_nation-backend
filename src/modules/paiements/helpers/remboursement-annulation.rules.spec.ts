import { Logger } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';

import { OrderHelper } from 'src/modules/order/helpers/order.helper';
import {
  CLE_REMBOURSEMENT_ANNULATION,
  bonSiRemboursementEchoue,
  modeRemboursementLu,
  rembourseALAnnulation,
} from './remboursement-annulation.rules';

describe('modeRemboursementLu', () => {
  it('absent, vide ou inconnu : à la main, rien ne part', () => {
    expect(modeRemboursementLu(null)).toBe('a_la_main');
    expect(modeRemboursementLu('')).toBe('a_la_main');
    expect(modeRemboursementLu('true')).toBe('a_la_main');
  });

  it('lit les trois modes', () => {
    expect(modeRemboursementLu('automatique')).toBe('automatique');
    expect(modeRemboursementLu(' Automatique_ou_bon ')).toBe('automatique_ou_bon');
    expect(modeRemboursementLu('a_la_main')).toBe('a_la_main');
  });

  it('seul « automatique_ou_bon » crée un bon', () => {
    expect(rembourseALAnnulation('a_la_main')).toBe(false);
    expect(rembourseALAnnulation('automatique')).toBe(true);
    expect(bonSiRemboursementEchoue('automatique')).toBe(false);
    expect(bonSiRemboursementEchoue('automatique_ou_bon')).toBe(true);
  });
});

describe('Annulation d’une commande payée : selon le réglage', () => {
  const commande = { id: 'o1', reference: 'ORD-261224-00001', customer_id: 'c1' } as never;
  const paiement = { id: 'p1', amount: 5000 };

  function helper(reglage: string | null, remboursementReussi: boolean) {
    const h = Object.create(OrderHelper.prototype) as OrderHelper;
    const prisma = {
      paiement: { findFirst: jest.fn().mockResolvedValue(paiement) },
      voucher: { create: jest.fn().mockResolvedValue({ code: 'CNR-1', initial_amount: 5000 }) },
    };
    const settingsService = { get: jest.fn().mockResolvedValue(reglage) };
    const paiementService = { refundPaiement: jest.fn().mockResolvedValue({ success: remboursementReussi }) };
    Object.assign(h, { prisma, settingsService, paiementService, logger: new Logger('essai') });
    jest.spyOn((h as unknown as { logger: Logger }).logger, 'log').mockImplementation(() => undefined);
    jest.spyOn((h as unknown as { logger: Logger }).logger, 'warn').mockImplementation(() => undefined);
    return { h, prisma, settingsService, paiementService };
  }

  it('sans réglage : ni remboursement ni bon', async () => {
    const { h, prisma, settingsService, paiementService } = helper(null, false);
    const meta: Record<string, unknown> = {};
    await h.handleStatusSpecificActions(commande, OrderStatus.CANCELLED, meta);
    expect(settingsService.get).toHaveBeenCalledWith(CLE_REMBOURSEMENT_ANNULATION);
    expect(paiementService.refundPaiement).not.toHaveBeenCalled();
    expect(prisma.voucher.create).not.toHaveBeenCalled();
    expect(meta._voucher).toBeUndefined();
  });

  it('« automatique » : le remboursement part, pas de bon s’il échoue', async () => {
    const { h, prisma, paiementService } = helper('automatique', false);
    await h.handleStatusSpecificActions(commande, OrderStatus.CANCELLED, {});
    expect(paiementService.refundPaiement).toHaveBeenCalledWith('p1');
    expect(prisma.voucher.create).not.toHaveBeenCalled();
  });

  it('« automatique_ou_bon » : bon de 90 jours si le remboursement échoue', async () => {
    const { h, prisma } = helper('automatique_ou_bon', false);
    const meta: Record<string, unknown> = {};
    await h.handleStatusSpecificActions(commande, OrderStatus.CANCELLED, meta);
    expect(prisma.voucher.create).toHaveBeenCalledTimes(1);
    expect(meta._voucher).toBeDefined();
  });

  it('« automatique_ou_bon » : pas de bon quand le remboursement réussit', async () => {
    const { h, prisma } = helper('automatique_ou_bon', true);
    await h.handleStatusSpecificActions(commande, OrderStatus.CANCELLED, {});
    expect(prisma.voucher.create).not.toHaveBeenCalled();
  });
});

describe('GET /paiements/remboursement-annulation', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PATH_METADATA } = require('@nestjs/common/constants');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { REQUIRE_PERMISSION_KEY } = require('src/modules/auth/decorators/user-require-permission');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PaiementsController } = require('../controllers/paiements.controller');
  const proto = PaiementsController.prototype;

  it('lisible par qui voit les commandes, sans autre réglage', () => {
    expect(Reflect.getMetadata(PATH_METADATA, proto.modeRemboursementAnnulation)).toBe('remboursement-annulation');
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.modeRemboursementAnnulation)).toEqual({
      module: 'orders',
      action: 'read',
    });
  });

  it('déclarée avant GET :id, sinon prise pour un identifiant', () => {
    const methodes = Object.getOwnPropertyNames(proto);
    expect(methodes.indexOf('modeRemboursementAnnulation')).toBeLessThan(methodes.indexOf('findOne'));
  });

  it('ne rend que le mode', async () => {
    const ctrl = Object.create(proto);
    ctrl.settings = { get: jest.fn().mockResolvedValue('automatique') };
    await expect(ctrl.modeRemboursementAnnulation()).resolves.toEqual({ mode: 'automatique' });
  });
});
