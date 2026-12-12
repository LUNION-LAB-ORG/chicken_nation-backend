/**
 * Purge de nuit des accusés d'envoi push (12/12) : plus de 30 jours, sort
 * connu ; les chiffres des campagnes, gardés sur la campagne, ne bougent pas.
 */
import { PurgePushTicketsTask, ticketsAPurger } from './purge-push-tickets.task';

const MAINTENANT = new Date('2026-12-12T03:50:00.000Z');
const IL_Y_A_30_J = new Date('2026-11-12T03:50:00.000Z');

describe('ticketsAPurger', () => {
  it('plus de 30 jours, jamais un accusé qui attend encore son reçu', () => {
    expect(ticketsAPurger(MAINTENANT, 30)).toEqual({ created_at: { lt: IL_Y_A_30_J }, status: { not: 'accepted' } });
  });

  it('conservation à 0 : rien à purger', () => {
    expect(ticketsAPurger(MAINTENANT, 0)).toBeNull();
  });
});

describe('PurgePushTicketsTask', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  function monter(ids: string[][]) {
    const lectures = [...ids];
    const prisma = {
      pushCampaignTicket: {
        findMany: jest.fn(async () => (lectures.shift() ?? []).map((id) => ({ id }))),
        deleteMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => ({ count: where.id.in.length })),
      },
      pushCampaign: { update: jest.fn(), updateMany: jest.fn() },
    };
    const tache = new PurgePushTicketsTask(prisma as never);
    jest.spyOn((tache as unknown as { logger: { log: () => void } }).logger, 'log').mockImplementation(() => undefined);
    return { prisma, tache };
  }

  it('supprime les accusés désignés, sans toucher aux chiffres des campagnes', async () => {
    delete process.env.PUSH_TICKETS_RETENTION_JOURS;
    delete process.env.DISABLE_PURGE_PUSH_TICKETS;
    const { prisma, tache } = monter([['t1', 't2']]);

    await expect(tache.purger(MAINTENANT)).resolves.toBe(2);
    expect(prisma.pushCampaignTicket.findMany).toHaveBeenCalledWith({
      where: ticketsAPurger(MAINTENANT, 30),
      select: { id: true },
      take: 5_000,
    });
    expect(prisma.pushCampaignTicket.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['t1', 't2'] } } });
    expect(prisma.pushCampaign.update).not.toHaveBeenCalled();
    expect(prisma.pushCampaign.updateMany).not.toHaveBeenCalled();
  });

  it('conservation réglée par l’environnement ; 0 : jamais ; coupée sur le second serveur', async () => {
    process.env.PUSH_TICKETS_RETENTION_JOURS = '60';
    delete process.env.DISABLE_PURGE_PUSH_TICKETS;
    const a = monter([['t1']]);
    await a.tache.purger(MAINTENANT);
    expect(a.prisma.pushCampaignTicket.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: ticketsAPurger(MAINTENANT, 60) }),
    );

    process.env.PUSH_TICKETS_RETENTION_JOURS = '0';
    const b = monter([['t1']]);
    await expect(b.tache.purger(MAINTENANT)).resolves.toBe(0);
    expect(b.prisma.pushCampaignTicket.findMany).not.toHaveBeenCalled();

    delete process.env.PUSH_TICKETS_RETENTION_JOURS;
    process.env.DISABLE_PURGE_PUSH_TICKETS = 'true';
    const c = monter([['t1']]);
    await expect(c.tache.purger(MAINTENANT)).resolves.toBe(0);
    expect(c.prisma.pushCampaignTicket.findMany).not.toHaveBeenCalled();
  });
});
