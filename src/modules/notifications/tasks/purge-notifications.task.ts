import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';

import { ilYaJours, joursLus, supprimerParLots } from 'src/common/utils/supprimer-par-lots';
import { PrismaService } from 'src/database/services/prisma.service';

/** Notification lue : gardée 30 jours. */
export const CONSERVATION_LUES_JOURS = 30;
/** Toute notification, lue ou non : gardée 90 jours. */
export const CONSERVATION_TOUTES_JOURS = 90;

/**
 * Ce qui part, d'après les deux conservations (0 = jamais pour l'une ou
 * l'autre). `null` : rien à purger.
 */
export function notificationsAPurger(
  maintenant: Date,
  joursLues: number,
  joursToutes: number,
): Prisma.NotificationWhereInput | null {
  const conditions: Prisma.NotificationWhereInput[] = [];
  if (joursLues > 0) conditions.push({ is_read: true, created_at: { lt: ilYaJours(maintenant, joursLues) } });
  if (joursToutes > 0) conditions.push({ created_at: { lt: ilYaJours(maintenant, joursToutes) } });
  if (conditions.length === 0) return null;
  return conditions.length === 1 ? conditions[0] : { OR: conditions };
}

/**
 * PURGE DE NUIT DES NOTIFICATIONS (cloche du back-office et de l'appli, 12/12).
 *
 * La table grossissait sans limite : `NotificationsService.cleanupOldNotifications`
 * existait, mais rien ne l'appelait. Chaque nuit à 03:40 (heure d'Abidjan) :
 *  - une notification lue part au bout de 30 jours ;
 *  - toute notification, lue ou non, part au bout de 90 jours.
 *
 * Réglable par `NOTIFICATIONS_RETENTION_LUES_JOURS` et
 * `NOTIFICATIONS_RETENTION_JOURS` (0 = jamais). Sans risque à deux serveurs
 * (la suppression est idempotente) ; le second peut la couper par
 * `DISABLE_PURGE_NOTIFICATIONS=true`. Par lots, dix minutes au plus par nuit.
 */
@Injectable()
export class PurgeNotificationsTask {
  private readonly logger = new Logger(PurgeNotificationsTask.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron('40 3 * * *', { timeZone: 'Africa/Abidjan' })
  async purger(maintenant: Date = new Date()): Promise<number> {
    if (process.env.DISABLE_PURGE_NOTIFICATIONS === 'true') return 0;
    const where = notificationsAPurger(
      maintenant,
      joursLus(process.env.NOTIFICATIONS_RETENTION_LUES_JOURS, CONSERVATION_LUES_JOURS),
      joursLus(process.env.NOTIFICATIONS_RETENTION_JOURS, CONSERVATION_TOUTES_JOURS),
    );
    if (!where) return 0;
    try {
      const bilan = await supprimerParLots(
        async (n) =>
          (await this.prisma.notification.findMany({ where, select: { id: true }, take: n })).map((l) => l.id),
        async (ids) => (await this.prisma.notification.deleteMany({ where: { id: { in: ids } } })).count,
      );
      if (bilan.supprimees > 0) {
        this.logger.log(
          `Notifications : ${bilan.supprimees} ligne(s) purgée(s) en ${bilan.lots} lot(s)${bilan.termine ? '' : ', la suite la nuit prochaine'}.`,
        );
      }
      return bilan.supprimees;
    } catch (err) {
      this.logger.warn(`Purge des notifications échouée : ${(err as Error)?.message ?? err}`);
      return 0;
    }
  }
}
