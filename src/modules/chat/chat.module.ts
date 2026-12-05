import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { ChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';
import { ChatController } from './chat.controller.js';
import { PrismaService } from '../../prisma.service.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';
import { ChatReadStateStore } from './chat-read-state.store.js';
import { ChatMessageSearchStore } from './chat-message-search.store.js';

@Module({
  imports: [
    IamModule,
  ],
  controllers: [ChatController],
  providers: [
    ChatGateway,
    ChatService,
    ChatReadStateStore,
    ChatMessageSearchStore,
    PrismaService,
    CloudStorageService,
  ],
  exports: [ChatGateway, ChatService, ChatReadStateStore, ChatMessageSearchStore, CloudStorageService],
})
export class ChatModule {}