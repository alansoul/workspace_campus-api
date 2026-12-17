/**
 * @file app.controller.ts
 * @description Exposes the root HTTP endpoint (`GET /`) for basic API availability checks.
 * @architecture Mounted at the application root by AppModule; delegates response formatting to AppService.
 */
import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service.js';

/**
 * Root NestJS controller handling requests to the base API path.
 */
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  /**
   * Handles `GET /` and returns a simple greeting string to confirm the server responds.
   */
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
