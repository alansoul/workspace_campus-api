/**
 * @file app.service.ts
 * @description Provides the minimal root service response used by AppController.
 * @architecture Injected into AppController (`GET /`) inside AppModule.
 */
import { Injectable } from '@nestjs/common';

/**
 * Root application service providing basic health/greeting output.
 */
@Injectable()
export class AppService {
  /**
   * Returns a static greeting string for the root endpoint.
   */
  getHello(): string {
    return 'Hello World!';
  }
}
