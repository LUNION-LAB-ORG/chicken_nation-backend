import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from 'src/database/services/prisma.service';
import { FIN_DE_PROMOTION, promotionsFiniesWhere } from '../utils/promotion-plat.rules';

/**
 * FIN DES PLATS EN PROMOTION (30/11) : chaque minute, les plats dont la date
 * de fin est passée sortent de promotion et reviennent à leur prix habituel.
 *
 * Une seule écriture conditionnée (`UPDATE ... WHERE`) : deux serveurs qui
 * passent en même temps ne font rien de plus qu'un seul. Aucune notification :
 * c'est une échéance prévue, pas un geste du personnel. Les applis relisent
 * leur menu dans les deux minutes.
 */
@Injectable()
export class DishPromotionTask {
  private readonly logger = new Logger(DishPromotionTask.name);
  private enCours = false;

  constructor(private readonly prisma: PrismaService) {}

  @Cron('30 * * * * *')
  async terminer(): Promise<number> {
    if (this.enCours) return 0;
    this.enCours = true;
    try {
      return await this.passage(new Date());
    } catch (e) {
      // Base injoignable : le prochain passage réessaiera.
      this.logger.warn(`Fin des promotions : passage interrompu : ${(e as Error)?.message}`);
      return 0;
    } finally {
      this.enCours = false;
    }
  }

  /** Un passage, à une heure donnée. Rend le nombre de plats sortis de promotion. */
  async passage(maintenant: Date): Promise<number> {
    const { count } = await this.prisma.dish.updateMany({
      where: promotionsFiniesWhere(maintenant),
      data: FIN_DE_PROMOTION,
    });
    if (count > 0) this.logger.log(`Fin des promotions : ${count} plat(s) revenu(s) à leur prix habituel`);
    return count;
  }
}
