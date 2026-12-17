/**
 * @file mongo.module.ts
 * @description Global NestJS module providing MongoService across the backend.
 * @architecture Marked `@Global()` and imported by AppModule so chat and other high-churn modules can inject MongoService without re-importing.
 */
import { Global, Module } from '@nestjs/common';
import { MongoService } from './mongo.service.js';

/**
 * Global NestJS module registering and exporting MongoService.
 */
@Global()
@Module({
  providers: [MongoService],
  exports: [MongoService],
})
export class MongoModule {}
