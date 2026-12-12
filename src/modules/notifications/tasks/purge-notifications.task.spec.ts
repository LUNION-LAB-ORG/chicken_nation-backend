/**
 * Purge de nuit des notifications (12/12) : lues au-delà de 30 jours, toutes
 * au-delà de 90 jours ; réglable, coupable, par lots.
 */
import { PurgeNotificationsTask, notificationsAPurger } from './purge-notifications.task';

const MAINTENANT = new Date('2026-12-12T03:40:00.000Z');
const IL_Y_A_30_J = new Date('2026-11-12T03:40:00.000Z');
const IL_Y_A_90_J = new Date('2026-09-13T03:40:00.000Z');

describe('notificationsAPurger', () => {
  it('par défaut : lues de plus de 30 jours, ou toutes de plus de 90 jours', () => {
    expect(notificationsAPurger(MAINTENANT, 30, 90)).toEqual({
      OR: [{ is_read: true, created_at: { lt: IL_Y_A_30_J } }, { created_at: { lt: IL_Y_A_90_J } }],
    });
  });

  it('une conservation à 0 retire sa condition ; les deux à 0 : rien à purger', () => {
    expect(notificationsAPurger(MAINTENANT, 0, 90)).toEqual({ created_at: { lt: IL_Y_A_90_J } });
    expect(notificationsAPurger(MAINTENANT, 30, 0)).toEqual({ is_read: true, created_at: { lt: IL_Y_A_30_J } });
    expect(notificationsAPurger(MAINTENANT, 0, 0)).toBeNull();
  });
});

describe('PurgeNotificationsTask', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  function monter(ids: string[][]) {
    const lectures = [...ids];
    const prisma = {
      notification: {
        findMany: jest.fn(async () => (lectures.shift() ?? []).map((id) => ({ id }))),
        deleteMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => ({ count: where.id.in.length })),
      },
    };
    const tache = new PurgeNotificationsTask(prisma as never);
    jest.spyOn((tache as unknown as { logger: { log: () => void } }).logger, 'log').mockImplementation(() => undefined);
    return { prisma, tache };
  }

  it('supprime par identifiants ce que la règle désigne, et rend le nombre', async () => {
    for (const cle of ['NOTIFICATIONS_RETENTION_LUES_JOURS', 'NOTIFICATIONS_RETENTION_JOURS', 'DISABLE_PURGE_NOTIFICATIONS']) {
      delete process.env[cle];
    }
    const { prisma, tache } = monter([['a', 'b', 'c']]);

    await expect(tache.purger(MAINTENANT)).resolves.toBe(3);
    expect(prisma.notification.findMany).toHaveBeenCalledWith({
      where: notificationsAPurger(MAINTENANT, 30, 90),
      select: { id: true },
      take: 5_000,
    });
    expect(prisma.notification.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['a', 'b', 'c'] } } });
  });

  it('conservations réglées par l’environnement', async () => {
    process.env.NOTIFICATIONS_RETENTION_LUES_JOURS = '0';
    process.env.NOTIFICATIONS_RETENTION_JOURS = '30';
    delete process.env.DISABLE_PURGE_NOTIFICATIONS;
    const { prisma, tache } = monter([['a']]);

    await tache.purger(MAINTENANT);
    expect(prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { created_at: { lt: IL_Y_A_30_J } } }),
    );
  });

  it('coupée sur le second serveur, ou conservations à 0 : rien n’est lu ni supprimé', async () => {
    process.env.DISABLE_PURGE_NOTIFICATIONS = 'true';
    const a = monter([['a']]);
    await expect(a.tache.purger(MAINTENANT)).resolves.toBe(0);
    expect(a.prisma.notification.findMany).not.toHaveBeenCalled();

    delete process.env.DISABLE_PURGE_NOTIFICATIONS;
    process.env.NOTIFICATIONS_RETENTION_LUES_JOURS = '0';
    process.env.NOTIFICATIONS_RETENTION_JOURS = '0';
    const b = monter([['a']]);
    await expect(b.tache.purger(MAINTENANT)).resolves.toBe(0);
    expect(b.prisma.notification.findMany).not.toHaveBeenCalled();
  });

  it('base injoignable : la tâche ne tombe pas', async () => {
    for (const cle of ['NOTIFICATIONS_RETENTION_LUES_JOURS', 'NOTIFICATIONS_RETENTION_JOURS', 'DISABLE_PURGE_NOTIFICATIONS']) {
      delete process.env[cle];
    }
    const { prisma, tache } = monter([]);
    jest.spyOn((tache as unknown as { logger: { warn: () => void } }).logger, 'warn').mockImplementation(() => undefined);
    prisma.notification.findMany.mockRejectedValue(new Error('P1001'));

    await expect(tache.purger(MAINTENANT)).resolves.toBe(0);
  });
});
