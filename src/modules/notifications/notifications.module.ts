import { Module, Global } from '@nestjs/common';
import { NotificationsService } from './services/notifications.service';
import { NotificationsController } from './controllers/notifications.controller';
import { NotificationsSenderService } from './services/notifications-sender.service';
import { NotificationsListener } from './listeners/notifications.listener';
import { NotificationsWebSocketService } from './websockets/notifications-websocket.service';
import { NotificationRecipientService } from './recipients/notification-recipient.service';
import { EmailService } from './services/email.service';
import { PurgeNotificationsTask } from './tasks/purge-notifications.task';
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService,
    NotificationRecipientService,
    NotificationsListener,
    NotificationsSenderService,
    NotificationsWebSocketService,
    EmailService,
    // Purge de nuit des notifications anciennes (12/12).
    PurgeNotificationsTask],
  exports: [
    NotificationsService,
    NotificationsSenderService,
    NotificationRecipientService,
    NotificationsListener,
    NotificationsWebSocketService,
    EmailService,
  ],
})
export class NotificationsModule { }
