import { EntityStatus, LoyaltyPointType } from '@prisma/client';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { REQUIRE_PERMISSION_KEY } from 'src/modules/auth/decorators/user-require-permission';
import {
  estBloque,
  MESSAGE_COMMANDE_CLIENT_BLOQUE,
  motifBlocageLu,
  raisonPointsPersonnel,
  statutApresDeblocage,
} from './client-bloque.rules';
import { CustomerService } from './services/customer.service';
import { AddressService } from './services/address.service';
import { CustomerController } from './controllers/customer.controller';
import { OrderHelper } from 'src/modules/order/helpers/order.helper';

describe('règles du client bloqué', () => {
  it('bloqué = INACTIVE, et rien d’autre', () => {
    expect(estBloque({ entity_status: EntityStatus.INACTIVE })).toBe(true);
    expect(estBloque({ entity_status: EntityStatus.ACTIVE })).toBe(false);
    expect(estBloque({ entity_status: EntityStatus.NEW })).toBe(false);
    expect(estBloque(null)).toBe(false);
  });

  it('motif exigé, nettoyé, borné', () => {
    expect(motifBlocageLu('  ')).toEqual({ refus: 'Indiquez pourquoi le client est bloqué.' });
    expect(motifBlocageLu(undefined)).toHaveProperty('refus');
    expect(motifBlocageLu('  Commandes   jamais récupérées ')).toEqual({ motif: 'Commandes jamais récupérées' });
    expect(motifBlocageLu('x'.repeat(501))).toHaveProperty('refus');
  });

  it('débloqué : actif s’il s’est déjà connecté, nouveau sinon', () => {
    expect(statutApresDeblocage({ last_login_at: new Date() })).toBe(EntityStatus.ACTIVE);
    expect(statutApresDeblocage({ last_login_at: null })).toBe(EntityStatus.NEW);
  });

  it('la ligne de points dit qui et pourquoi', () => {
    expect(raisonPointsPersonnel('ajouter', 'Geste après un retard', 'Agent Awa')).toBe(
      'Ajoutés par le service client (Agent Awa) : Geste après un retard',
    );
    expect(raisonPointsPersonnel('retirer', 'Erreur de saisie')).toBe('Retirés par le service client : Erreur de saisie');
  });
});

describe('CustomerService : bloquer, débloquer, points, notifications', () => {
  const creer = (client: Record<string, unknown> | null) => {
    const prisma = {
      customer: {
        findFirst: jest.fn().mockResolvedValue(client),
        findUnique: jest.fn().mockResolvedValue({ id: 'client-essai', total_points: 0 }),
        update: jest.fn(async ({ data }) => ({ id: 'client-essai', ...data })),
      },
      notificationSetting: { upsert: jest.fn(async (args) => args) },
    };
    const fidelite = { addPoints: jest.fn(), redeemPoints: jest.fn() };
    const service = new CustomerService(prisma as never, {} as never, {} as never, fidelite as never);
    return { service, prisma, fidelite };
  };
  const agent = { id: 'agent-1', fullname: 'Agent Awa' };

  it('bloquer : INACTIVE, motif, date et auteur', async () => {
    const { service, prisma } = creer({ id: 'client-essai' });
    await service.bloquer('client-essai', ' Faux numéro ', agent);
    expect(prisma.customer.update.mock.calls[0][0].data).toMatchObject({
      entity_status: EntityStatus.INACTIVE,
      bloque_motif: 'Faux numéro',
      bloque_par_id: 'agent-1',
      bloque_par_nom: 'Agent Awa',
      bloque_le: expect.any(Date),
    });
  });

  it('bloquer sans motif : refusé, rien n’est écrit', async () => {
    const { service, prisma } = creer({ id: 'client-essai' });
    await expect(service.bloquer('client-essai', '', agent)).rejects.toThrow('Indiquez pourquoi');
    expect(prisma.customer.update).not.toHaveBeenCalled();
  });

  it('client supprimé ou inconnu : introuvable', async () => {
    const { service } = creer(null);
    await expect(service.bloquer('client-essai', 'Motif valable', agent)).rejects.toThrow('Client introuvable');
  });

  it('débloquer : statut rendu, traces du blocage vidées', async () => {
    const { service, prisma } = creer({ id: 'client-essai', entity_status: EntityStatus.INACTIVE, last_login_at: new Date() });
    await service.debloquer('client-essai');
    expect(prisma.customer.update.mock.calls[0][0].data).toEqual({
      entity_status: EntityStatus.ACTIVE,
      bloque_le: null,
      bloque_motif: null,
      bloque_par_id: null,
      bloque_par_nom: null,
    });
  });

  it('débloquer un client qui ne l’est pas : refusé', async () => {
    const { service } = creer({ id: 'client-essai', entity_status: EntityStatus.ACTIVE, last_login_at: null });
    await expect(service.debloquer('client-essai')).rejects.toThrow("n'est pas bloqué");
  });

  it('ajouter des points : points bonus, motif et auteur sur la ligne', async () => {
    const { service, fidelite } = creer({ id: 'client-essai', total_points: 10 });
    await service.pointsParPersonnel('client-essai', { sens: 'ajouter', points: 50, motif: 'Geste commercial' }, agent);
    expect(fidelite.addPoints).toHaveBeenCalledWith({
      customer_id: 'client-essai',
      points: 50,
      type: LoyaltyPointType.BONUS,
      reason: 'Ajoutés par le service client (Agent Awa) : Geste commercial',
    });
  });

  it('retirer des points : sans le minimum d’utilisation, jamais plus que le solde', async () => {
    const { service, fidelite } = creer({ id: 'client-essai', total_points: 30 });
    await service.pointsParPersonnel('client-essai', { sens: 'retirer', points: 5, motif: 'Erreur de saisie' }, agent);
    expect(fidelite.redeemPoints).toHaveBeenCalledWith(
      { customer_id: 'client-essai', points: 5, reason: 'Retirés par le service client (Agent Awa) : Erreur de saisie' },
      { sansMinimum: true },
    );
    await expect(
      service.pointsParPersonnel('client-essai', { sens: 'retirer', points: 31, motif: 'Erreur de saisie' }, agent),
    ).rejects.toThrow("Le client n'a que 30 points.");
  });

  it('points sans motif : refusés', async () => {
    const { service, fidelite } = creer({ id: 'client-essai', total_points: 30 });
    await expect(
      service.pointsParPersonnel('client-essai', { sens: 'ajouter', points: 5, motif: ' ' }, agent),
    ).rejects.toThrow('Indiquez pourquoi les points changent.');
    expect(fidelite.addPoints).not.toHaveBeenCalled();
  });

  it('notifications : seulement les trois réglages de l’appli', async () => {
    const { service, prisma } = creer({ id: 'client-essai' });
    await service.notificationsParPersonnel('client-essai', { promotions: false, expo_push_token: 'x' } as never);
    const args = prisma.notificationSetting.upsert.mock.calls[0][0];
    expect(args.update).toEqual({ promotions: false });
    expect(args.create).toEqual({ customer_id: 'client-essai', promotions: false });
  });
});

describe('AddressService : ajout et suppression par le personnel', () => {
  const creer = (client: unknown = { id: 'client-essai' }) => {
    const prisma = {
      customer: { findFirst: jest.fn().mockResolvedValue(client) },
      address: {
        create: jest.fn(async ({ data }) => data),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    return { service: new AddressService(prisma as never), prisma };
  };

  it('ajoute au client de l’URL, champs de la liste blanche seulement', async () => {
    const { service, prisma } = creer();
    await service.creerParPersonnel('client-essai', {
      title: ' Bureau ',
      address: 'Plateau, rue du Commerce',
      latitude: 5.32,
      longitude: -4.02,
      customer_id: 'autre-client',
    });
    expect(prisma.address.create.mock.calls[0][0].data).toMatchObject({
      title: 'Bureau',
      customer_id: 'client-essai',
    });
  });

  it('point hors Côte d’Ivoire ou absent : refusé', async () => {
    const { service, prisma } = creer();
    await expect(
      service.creerParPersonnel('client-essai', { title: 'Maison', address: 'Paris', latitude: 48.85, longitude: 2.35 }),
    ).rejects.toThrow("Le point doit être en Côte d'Ivoire.");
    await expect(service.creerParPersonnel('client-essai', { title: 'Maison', address: 'Cocody' })).rejects.toThrow(
      "Le point de l'adresse est incomplet.",
    );
    expect(prisma.address.create).not.toHaveBeenCalled();
  });

  it('supprime seulement une adresse de ce client', async () => {
    const { service, prisma } = creer();
    await service.supprimerParPersonnel('client-essai', 'adresse-1');
    expect(prisma.address.deleteMany).toHaveBeenCalledWith({ where: { id: 'adresse-1', customer_id: 'client-essai' } });
    prisma.address.deleteMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.supprimerParPersonnel('client-essai', 'adresse-autre')).rejects.toThrow('Adresse introuvable');
  });
});

describe('commande pour un client bloqué', () => {
  it('le call center ne peut pas lui créer de commande', async () => {
    const helper = Object.create(OrderHelper.prototype);
    helper.prisma = {
      customer: { findFirst: jest.fn().mockResolvedValue({ id: 'client-essai', phone: '+2250700000001', entity_status: EntityStatus.INACTIVE }) },
    };
    await expect(helper.resolveCustomerData({ customer_id: 'client-essai' })).rejects.toThrow(MESSAGE_COMMANDE_CLIENT_BLOQUE);
  });
});

describe('routes de la fiche client : administrateur et call center (CLIENTS UPDATE)', () => {
  const proto = CustomerController.prototype as unknown as Record<string, object>;
  it.each([
    ['bloquer', 'admin/:id/bloquer', RequestMethod.PATCH],
    ['debloquer', 'admin/:id/debloquer', RequestMethod.PATCH],
    ['notificationsClient', 'admin/:id/notifications', RequestMethod.PATCH],
    ['pointsClient', 'admin/:id/points', RequestMethod.POST],
    ['ajouterAdresse', 'admin/:id/addresses', RequestMethod.POST],
    ['supprimerAdresse', 'admin/:id/addresses/:addressId', RequestMethod.DELETE],
  ])('%s : %s', (methode, chemin, verbe) => {
    expect(Reflect.getMetadata(PATH_METADATA, proto[methode])).toBe(chemin);
    expect(Reflect.getMetadata(METHOD_METADATA, proto[methode])).toBe(verbe);
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto[methode])).toEqual({ module: 'clients', action: 'update' });
  });
});

describe('liste des clients', () => {
  it('garde les clients bloqués : on les retrouve pour les débloquer, et au numéro', () => {
    const service = new CustomerService({} as never, {} as never, {} as never);
    const where = (service as unknown as { buildWhereClause: (q: object) => { entity_status: unknown } }).buildWhereClause({});
    expect(where.entity_status).toEqual({ in: [EntityStatus.ACTIVE, EntityStatus.INACTIVE] });
  });
});
