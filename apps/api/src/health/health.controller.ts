import { Controller, Get, Res } from '@nestjs/common'
import type { Response } from 'express'

import { HealthService, type HealthReport } from './health.service'

@Controller('healthz')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /**
   * GET /healthz
   *
   * 200 -> the API is up AND the database answered.
   * 503 -> something underneath is broken. Do not send traffic here.
   *
   * The status code matters more than the body. Load balancers, Kubernetes
   * and uptime monitors read the code, not the words.
   */
  @Get()
  async check(@Res({ passthrough: true }) res: Response): Promise<HealthReport> {
    const report = await this.health.check()
    res.status(report.status === 'ok' ? 200 : 503)
    return report
  }
}
