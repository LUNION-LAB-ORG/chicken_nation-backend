/**
 * Correction du numéro d'un contact depuis la fiche (16/12) : règles du
 * VRAI CrmContactService, base simulée au plus juste (la correction ne lit
 * que la fiche, l'autre fiche du numéro et le compte qui le porte).
 */
jest.mock('src/socket-io/gateways/app.gateway', () => ({ AppGateway: class {} }));
jest.mock('src/database/services/prisma.service', () => ({ PrismaService: class {} }));

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { CrmEventType, CrmStatus, User } from '@prisma/client';
import { CrmAccessService } from './crm-access.service';
import { coordonneesMasquees } from 'src/common/securite/masquer-contacts.interceptor';
import { CODE_NUMERO_DEJA_PRIS, CrmContactService, sansNumeros } from './crm-contact.service';
import { CrmEventsService } from './crm-events.service';

const AGENT = { id: 'u-awa', role: 'CALL_CENTER' } as unknown as User;
const ID = '0c1a0000-0000-4000-8000-000000000001';

type Fiche = {
  id: string;
  customer_id: string | null;
  status: CrmStatus;
  phone: string | null;
  phone_key: string | null;
};

function monter(opts: {
  fiche?: Fiche | null;
  autreFiche?: { name: string | null; customer: { first_name: string | null; last_name: string | null } | null } | null;
  client?: { first_name: string | null; last_name: string | null } | null;
  ecrites?: number;
}) {
  const fiche: Fiche | null =
    opts.fiche === undefined
      ? { id: ID, customer_id: null, status: CrmStatus.A_APPELER, phone: '0142464923', phone_key: '0142464923' }
      : opts.fiche;
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    crmContact: {
      findFirst: jest.fn().mockResolvedValue(opts.autreFiche ?? null),
      updateMany: jest.fn().mockResolvedValue({ count: opts.ecrites ?? 1 }),
    },
    $queryRaw: jest.fn().mockResolvedValue(opts.client ? [opts.client] : []),
    crmEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    crmContact: {
      findFirst: jest.fn().mockResolvedValue(
        fiche && { ...fiche, assigned_to_id: AGENT.id, campaign_id: null, segment: 'GLOVO', segment_since: new Date() },
      ),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const access = { assertPeutTraiter: jest.fn().mockResolvedValue('sien') } as unknown as CrmAccessService;
  const events = new CrmEventsService(prisma as any, { emitToBackoffice: jest.fn() } as any);
  const signaler = jest.spyOn(events, 'signaler').mockImplementation(() => undefined);
  const service = new CrmContactService(prisma as any, access, events);
  return { service, prisma, tx, access, signaler };
}

/** Le refus levé par la correction, pour en lire le corps. */
async function refus(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as Error & { getResponse?: () => unknown };
  }
  throw new Error('La correction aurait dû être refusée');
}

describe('Corriger le numéro d’un contact', () => {
  it('écrit le numéro complet et sa clé, garde l’ancien au journal avec l’auteur', async () => {
    const m = monter({});
    const r = await m.service.corrigerTelephone(AGENT, ID, { telephone: '07 07 00 00 00' });

    expect(r).toEqual({ id: ID, telephone: '2250707000000', remis_a_appeler: false });
    expect(m.tx.crmContact.updateMany).toHaveBeenCalledWith({
      where: { id: ID, customer_id: null, phone_key: '0142464923' },
      data: { phone: '2250707000000', phone_key: '0707000000' },
    });
    const [[{ data: journal }]] = m.tx.crmEvent.createMany.mock.calls;
    expect(journal).toEqual([
      expect.objectContaining({
        contact_id: ID,
        type: CrmEventType.NUMERO_CORRIGE,
        actor_id: AGENT.id,
        label: 'Numéro corrigé : 01 42 46 49 23 → 07 07 00 00 00',
      }),
    ]);
    expect(m.signaler).toHaveBeenCalledWith([ID], 'identite');
  });

  it('accepte le numéro avec indicatif, en chiffres ou avec des espaces', async () => {
    for (const saisie of ['+225 07 07 00 00 00', '2250707000000', '00225 0707000000']) {
      const m = monter({});
      const r = await m.service.corrigerTelephone(AGENT, ID, { telephone: saisie });
      expect(r.telephone).toBe('2250707000000');
    }
  });

  it('verrouille les deux numéros, dans un ordre fixe', async () => {
    const m = monter({});
    await m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' });
    const verrous = m.tx.$executeRaw.mock.calls.map((c: unknown[]) => c[2]);
    expect(verrous).toEqual(['0142464923', '0707000000']);
  });

  it('remet « à appeler » une fiche classée injoignable, et le dit au journal', async () => {
    const m = monter({
      fiche: { id: ID, customer_id: null, status: CrmStatus.INJOIGNABLE, phone: '0142464923', phone_key: '0142464923' },
    });
    const r = await m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' });

    expect(r.remis_a_appeler).toBe(true);
    expect(m.tx.crmContact.updateMany.mock.calls[0][0].data.status).toBe(CrmStatus.A_APPELER);
    expect(m.tx.crmEvent.createMany.mock.calls[0][0].data[0].label).toMatch(/, remis à appeler$/);
  });

  it('ne touche pas au statut d’une fiche qui n’était pas injoignable', async () => {
    const m = monter({
      fiche: { id: ID, customer_id: null, status: CrmStatus.COUPON_ENVOYE, phone: '0142464923', phone_key: '0142464923' },
    });
    await m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' });
    expect(m.tx.crmContact.updateMany.mock.calls[0][0].data).not.toHaveProperty('status');
  });

  it('refuse un client qui a un compte : il se connecte avec ce numéro', async () => {
    const m = monter({
      fiche: { id: ID, customer_id: 'c-1', status: CrmStatus.A_APPELER, phone: '0142464923', phone_key: '0142464923' },
    });
    const e = await refus(m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' }));
    expect(e).toBeInstanceOf(BadRequestException);
    expect(e.message).toMatch(/compte sur l'application/);
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuse un numéro déjà porté par une autre fiche, en la nommant', async () => {
    const m = monter({ autreFiche: { name: 'Koné Salif', customer: null } });
    const e = await refus(m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' }));
    expect(e).toBeInstanceOf(ConflictException);
    expect(e.message).toMatch(/Koné Salif/);
    expect(e.getResponse?.()).toMatchObject({ code: CODE_NUMERO_DEJA_PRIS });
    expect(m.tx.crmContact.updateMany).not.toHaveBeenCalled();
  });

  it('refuse le numéro du compte d’un client, en le nommant', async () => {
    const m = monter({ client: { first_name: 'Awa', last_name: 'Traoré' } });
    const e = await refus(m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' }));
    expect(e).toBeInstanceOf(ConflictException);
    expect(e.message).toMatch(/compte de Awa Traoré/);
    expect(e.getResponse?.()).toMatchObject({ code: CODE_NUMERO_DEJA_PRIS });
    expect(m.tx.crmContact.updateMany).not.toHaveBeenCalled();
  });

  it('cherche l’autre fiche et le compte sur les 10 derniers chiffres', async () => {
    const m = monter({});
    await m.service.corrigerTelephone(AGENT, ID, { telephone: '+225 07 07 00 00 00' });
    expect(m.tx.crmContact.findFirst.mock.calls[0][0].where).toMatchObject({ id: { not: ID }, phone_key: '0707000000' });
    // Requête SQL : la clé passe en paramètre, jamais collée dans le texte.
    const [morceaux, ...valeurs] = m.tx.$queryRaw.mock.calls[0];
    expect(morceaux.join('?')).toMatch(/right\(regexp_replace\(c\."phone", '\\D', '', 'g'\), 10\) = \?/);
    expect(valeurs).toEqual(['0707000000']);
  });

  it('refuse un numéro invalide, sans rien lire', async () => {
    for (const saisie of ['07 07 00 00', 'abc', '+33 6 12 34 56 78', '+225 7 07 00 00 00']) {
      const m = monter({});
      const e = await refus(m.service.corrigerTelephone(AGENT, ID, { telephone: saisie }));
      expect(e).toBeInstanceOf(BadRequestException);
      expect(m.prisma.crmContact.findFirst).not.toHaveBeenCalled();
    }
  });

  it('refuse le même numéro', async () => {
    const m = monter({});
    const e = await refus(m.service.corrigerTelephone(AGENT, ID, { telephone: '01 42 46 49 23' }));
    expect(e).toBeInstanceOf(BadRequestException);
    expect(e.message).toBe("C'est déjà son numéro.");
  });

  it('n’écrit rien au journal si la fiche a changé entre-temps', async () => {
    const m = monter({ ecrites: 0 });
    const e = await refus(m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' }));
    expect(e).toBeInstanceOf(ConflictException);
    expect(m.tx.crmEvent.createMany).not.toHaveBeenCalled();
  });

  it('vérifie le droit de l’agent sur la fiche avant tout', async () => {
    const m = monter({});
    (m.access.assertPeutTraiter as jest.Mock).mockRejectedValueOnce(new BadRequestException('Ce client est suivi par un collègue'));
    await expect(m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' })).rejects.toThrow('collègue');
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('fiche introuvable', async () => {
    const m = monter({ fiche: null });
    await expect(m.service.corrigerTelephone(AGENT, ID, { telephone: '0707000000' })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('Journal : la correction sans les numéros', () => {
  it('retire les numéros du libellé, et seulement pour une correction', () => {
    const corrige = { type: CrmEventType.NUMERO_CORRIGE, label: 'Numéro corrigé : 01 42 46 49 23 → 07 07 00 00 00' };
    const appel = { type: CrmEventType.APPEL, label: 'Appel : pas de réponse' };
    expect(sansNumeros(corrige).label).toBe('Numéro corrigé');
    expect(sansNumeros(appel)).toBe(appel);
  });

  it('le marketing lit le journal sans les numéros, le centre d’appels avec', () => {
    expect(coordonneesMasquees('MARKETING')).toBe(true);
    expect(coordonneesMasquees('CALL_CENTER')).toBe(false);
  });
});
