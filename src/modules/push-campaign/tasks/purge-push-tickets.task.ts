import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';

import { ilYaJours, joursLus, supprimerParLots } from 'src/common/utils/supprimer-par-lots';
import { PrismaService } from 'src/database/services/prisma.service';

/** Accusés d'envoi d'une campagne push : gardés 30 jours. */
export const CONSERVATION_TICKETS_JOURS = 30;

/**
 * Ce qui part : les accusés de plus de `jours` jours dont le sort est connu.
 * Un accusé encore « accepted » attend son reçu (24 h au plus, `PushReceiptTask`) :
 * il n'est jamais supprimé. `null` : rien à purger.
 */
export function ticketsAPurger(maintenant: Date, jours: number): Prisma.PushCampaignTicketWhereInput | null {
  if (jours <= 0) return null;
  return { created_at: { lt: ilYaJours(maintenant, jours) }, status: { not: 'accepted' } };
}

/**
 * PURGE DE NUIT DES ACCUSÉS D'ENVOI PUSH (`PushCampaignTicket`, 12/12).
 *
 * Une ligne par téléphone et par campagne : une campagne à tous les clients
 * en ajoute plus de vingt mille. Ils ne servent qu'à relire les reçus d'Expo,
 * dans les 24 heures. Les chiffres d'une campagne (envoyés, livrés, échecs,
 * ouvertures) sont gardés sur la campagne elle-même (`PushCampaign.total_*`) :
 * ils restent intacts. Les ouvertures (`PushCampaignOpen`) ne sont pas touchées.
 *
 * Chaque nuit à 03:50 (heure d'Abidjan), les accusés de plus de 30 jours
 * partent. Réglable par `PUSH_TICKETS_RETENTION_JOURS` (0 = jamais) ; le second
 * serveur peut la couper par `DISABLE_PURGE_PUSH_TICKETS=true`. Par lots, dix
 * minutes au plus par nuit.
 */
@Injectable()
export class PurgePushTicketsTask {
  private readonly logger = new Logger(PurgePushTicketsTask.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron('50 3 * * *', { timeZone: 'Africa/Abidjan' })
  async purger(maintenant: Date = new Date()): Promise<number> {
    if (process.env.DISABLE_PURGE_PUSH_TICKETS === 'true') return 0;
    const where = ticketsAPurger(
      maintenant,
      joursLus(process.env.PUSH_TICKETS_RETENTION_JOURS, CONSERVATION_TICKETS_JOURS),
    );
    if (!where) return 0;
    try {
      const bilan = await supprimerParLots(
        async (n) =>
          (await this.prisma.pushCampaignTicket.findMany({ where, select: { id: true }, take: n })).map((l) => l.id),
        async (ids) => (await this.prisma.pushCampaignTicket.deleteMany({ where: { id: { in: ids } } })).count,
      );
      if (bilan.supprimees > 0) {
        this.logger.log(
          `Accusés d'envoi push : ${bilan.supprimees} ligne(s) purgée(s) en ${bilan.lots} lot(s)${bilan.termine ? '' : ', la suite la nuit prochaine'}.`,
        );
      }
      return bilan.supprimees;
    } catch (err) {
      this.logger.warn(`Purge des accusés d'envoi push échouée : ${(err as Error)?.message ?? err}`);
      return 0;
    }
  }
}
