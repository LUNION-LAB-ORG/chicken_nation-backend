import { Module } from '@nestjs/common';
import { PushCampaignService } from './push-campaign.service';
import { PushCampaignController } from './push-campaign.controller';
import { PushOpenController } from './push-open.controller';
import { PushScheduledTask } from './tasks/push-scheduled.task';
import { PushReceiptTask } from './tasks/push-receipt.task';
import { PurgePushTicketsTask } from './tasks/purge-push-tickets.task';

@Module({
  controllers: [PushCampaignController, PushOpenController],
  // PurgePushTicketsTask : purge de nuit des accusés d'envoi anciens (12/12).
  providers: [PushCampaignService, PushScheduledTask, PushReceiptTask, PurgePushTicketsTask],
  exports: [PushCampaignService],
})
export class PushCampaignModule {}
