import { BadRequestException, NotFoundException } from '@nestjs/common';

import {
  champsAdresseModifiables,
  clesCacheFicheClient,
  refusPointAdresse,
} from './adresse-par-personnel.rules';
import { AddressService } from './services/address.service';

describe('refusPointAdresse', () => {
  it('accepte un point à Abidjan', () => {
    expect(refusPointAdresse(5.4321, -3.9614)).toBeNull();
  });

  it('refuse 0,0, le point des coordonnées manquantes', () => {
    expect(refusPointAdresse(0, 0)).toBe("Le point doit être en Côte d'Ivoire.");
  });

  it('refuse une latitude et une longitude inversées', () => {
    expect(refusPointAdresse(-3.9614, 5.4321)).toBe("Le point doit être en Côte d'Ivoire.");
  });

  it('refuse un point incomplet', () => {
    expect(refusPointAdresse(undefined, -3.96)).toBe("Le point de l'adresse est incomplet.");
    expect(refusPointAdresse(Number.NaN, -3.96)).toBe("Le point de l'adresse est incomplet.");
  });
});

describe('champsAdresseModifiables', () => {
  it('ne garde que les champs de l’adresse, jamais le client ni les dates', () => {
    expect(
      champsAdresseModifiables({
        title: 'Maison',
        address: 'Cocody, Angré 8e tranche',
        latitude: 5.39,
        longitude: -3.98,
        customer_id: 'autre-client',
        id: 'autre-adresse',
        created_at: '2020-01-01',
      }),
    ).toEqual({ title: 'Maison', address: 'Cocody, Angré 8e tranche', latitude: 5.39, longitude: -3.98 });
  });

  it('ignore un champ du mauvais type', () => {
    expect(champsAdresseModifiables({ latitude: '5.39', title: 12 })).toEqual({});
  });
});

describe('clesCacheFicheClient', () => {
  it('vise les entrées du siège ET celle de l’auteur, jamais l’URL seule', () => {
    const cles = clesCacheFicheClient('c1', {
      id: 'u1',
      type: 'BACKOFFICE',
      restaurant_id: null,
      role: 'CALL_CENTER',
    });
    expect(cles).toContain('/api/v1/customer/c1::staff:BACKOFFICE:all:ADMIN');
    expect(cles).toContain('/api/v1/customer/c1::staff:BACKOFFICE:all:CALL_CENTER');
    expect(cles).not.toContain('/api/v1/customer/c1');
    // Pas de doublon quand l'auteur est déjà un rôle du siège.
    expect(new Set(cles).size).toBe(cles.length);
  });

  it('ajoute l’entrée d’un auteur rattaché à un restaurant', () => {
    expect(
      clesCacheFicheClient('c1', { type: 'RESTAURANT', restaurant_id: 'r1', role: 'MANAGER' }),
    ).toContain('/api/v1/customer/c1::staff:RESTAURANT:r1:MANAGER');
  });
});

describe('AddressService.modifierParPersonnel', () => {
  function service(actuelle: { latitude: number; longitude: number } | null, count = 1) {
    const prisma = {
      address: {
        findFirst: jest.fn().mockResolvedValue(actuelle),
        updateMany: jest.fn().mockResolvedValue({ count }),
        findUnique: jest.fn().mockResolvedValue({ id: 'a1', title: 'Maison' }),
      },
    };
    return { prisma, svc: new AddressService(prisma as never) };
  }

  it('écrit le nouveau point sur l’adresse du client de l’URL', async () => {
    const { prisma, svc } = service({ latitude: 5.43, longitude: -3.96 });
    await svc.modifierParPersonnel('c1', 'a1', { latitude: 5.39, longitude: -3.98, customer_id: 'x' });
    expect(prisma.address.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'a1', customer_id: 'c1' } }),
    );
    const appel = prisma.address.updateMany.mock.calls[0][0];
    expect(appel.where).toEqual({ id: 'a1', customer_id: 'c1' });
    expect(appel.data).toMatchObject({ latitude: 5.39, longitude: -3.98 });
    expect(appel.data.updated_at).toBeInstanceOf(Date);
    expect(appel.data).not.toHaveProperty('customer_id');
  });

  it('répond « introuvable » pour l’adresse d’un autre client, sans rien écrire', async () => {
    const { prisma, svc } = service(null);
    await expect(svc.modifierParPersonnel('c1', 'a-autre', { title: 'X' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.address.updateMany).not.toHaveBeenCalled();
  });

  it('refuse un point hors de Côte d’Ivoire, même si une seule coordonnée change', async () => {
    const { prisma, svc } = service({ latitude: 5.43, longitude: -3.96 });
    await expect(svc.modifierParPersonnel('c1', 'a1', { latitude: 0 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.address.updateMany).not.toHaveBeenCalled();
  });

  it('refuse un nom ou un texte vide', async () => {
    const { svc } = service({ latitude: 5.43, longitude: -3.96 });
    await expect(svc.modifierParPersonnel('c1', 'a1', { title: '   ' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(svc.modifierParPersonnel('c1', 'a1', { address: '' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('change le nom seul sans regarder le point', async () => {
    const { prisma, svc } = service({ latitude: 5.43, longitude: -3.96 });
    await svc.modifierParPersonnel('c1', 'a1', { title: 'Bureau' });
    expect(prisma.address.updateMany.mock.calls[0][0].data).toMatchObject({ title: 'Bureau' });
  });
});
