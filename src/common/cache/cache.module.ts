/**
 * @file cache.module.ts
 * @description Global NestJS module that exposes CacheService across all feature modules.
 * @architecture Marked `@Global()` and imported by AppModule so any service can inject CacheService without re-importing CacheModule.
 */
import { Global, Module } from '@nestjs/common';
import { CacheService } from './cache.service.js';

/**
 * Global NestJS module registering and exporting the two-tier CacheService.
 */
@Global()
@Module({
  providers: [CacheService],
  exports: [CacheService],
})
export class CacheModule {}
