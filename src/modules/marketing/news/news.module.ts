import { Module } from '@nestjs/common';
import { NewsAdminController } from './controllers/news-admin.controller';
import { NewsController } from './controllers/news.controller';
import { NewsService } from './services/news.service';
import { ALaUneController } from './controllers/a-la-une.controller';
import { ALaUneService } from './services/a-la-une.service';
import { S3Module } from 'src/s3/s3.module';

@Module({
    imports: [S3Module],
    controllers: [NewsController, NewsAdminController, ALaUneController],
    providers: [NewsService, ALaUneService],
    exports: [NewsService, ALaUneService],
})
export class NewsModule { }