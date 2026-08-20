import { Injectable } from '@nestjs/common'
import type { CatSummary } from '@meowpay/shared'
import { InjectDataSource } from '@nestjs/typeorm'
import { DataSource } from 'typeorm'

import { returnedRows } from '../common/database/query-result'

interface CatRow {
  id: string
  handle: string
  display_name: string
}

@Injectable()
export class CatsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Every cat you could send treats to.
   *
   * The join is not decoration: it is what keeps `@treasury` out of the list.
   * The treasury holds the ISSUER account - the one allowed to go negative,
   * because it is where treats come from. Showing it in a "send to" picker
   * would invite somebody to try, and the transfer rules would refuse it, but
   * the better answer is that it is never offered.
   */
  async listSendableCats(): Promise<CatSummary[]> {
    const rows = returnedRows<CatRow>(
      await this.dataSource.query(
        `SELECT c.id, c.handle, c.display_name
         FROM cats c
         JOIN accounts a ON a.cat_id = c.id
         WHERE a.kind = 'CUSTOMER'
         ORDER BY c.handle`,
      ),
    )

    return rows.map(toCatSummary)
  }
}

export function toCatSummary(row: CatRow): CatSummary {
  return { id: row.id, handle: row.handle, displayName: row.display_name }
}
