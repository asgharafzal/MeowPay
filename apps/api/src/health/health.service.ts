import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { DataSource } from 'typeorm'

export interface HealthReport {
  status: 'ok' | 'error'
  uptimeSeconds: number
  database: { status: 'up'; latencyMs: number; server: string } | { status: 'down'; error: string }
}

@Injectable()
export class HealthService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * A health check is only worth having if it touches the thing that breaks.
   *
   * "The web server answered" tells you almost nothing - the process can be
   * alive while the database is unreachable, and every request still fails.
   * So we run a real query and report how long it took.
   */
  async check(): Promise<HealthReport> {
    const uptimeSeconds = Math.round(process.uptime())
    const startedAt = process.hrtime.bigint()

    try {
      const rows: Array<{ server: string }> = await this.dataSource.query(
        `SELECT current_setting('server_version') AS server`,
      )
      const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000

      return {
        status: 'ok',
        uptimeSeconds,
        database: {
          status: 'up',
          latencyMs: Math.round(latencyMs * 100) / 100,
          server: `PostgreSQL ${rows[0]?.server ?? 'unknown'}`,
        },
      }
    } catch (error) {
      return {
        status: 'error',
        uptimeSeconds,
        database: {
          status: 'down',
          error: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }
}
