/**
 * @file chat.module.ts
 * @description NestJS feature module wiring together the chat REST controller, WebSocket gateway, core service, and NoSQL/cloud storage providers.
 * @architecture Imports `IamModule` for JWT authentication; exports chat services and stores so sibling modules (such as Circle) can emit events and share storage.
 */
import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { ChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';
import { ChatController } from './chat.controller.js';
import { PrismaService } from '../../prisma.service.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';
import { ChatReadStateStore } from './chat-read-state.store.js';
import { ChatMessageSearchStore } from './chat-message-search.store.js';

/**
 * Registers and exports all providers required for real-time messaging, presence, file uploads, and read/search projections.
 */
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