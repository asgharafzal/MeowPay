import { Injectable } from '@nestjs/common'
import type { AccountResponse } from '@meowpay/shared'
import { InjectDataSource } from '@nestjs/typeorm'
import { DataSource } from 'typeorm'

import type { Cat } from '../cats/cat.entity'
import { crumbsFromDatabase } from '../common/database/bigint.transformer'
import { returnedRows } from '../common/database/query-result'
import { AppError } from '../common/errors/app-error'

/** The currency this slice deals in. Multi-currency is out of scope. */
export const TREAT = 'TREAT'

interface AccountRow {
  id: string
  currency: string
  balance_minor: string
  updated_at: Date
}

@Injectable()
export class AccountsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * A cat's wallet.
   *
   * One row, found through `uq_accounts_cat_currency` - the same unique index
   * that guarantees there is only ever one row to find. The rule and the
   * lookup are the same object, which is why the balance read costs one index
   * hit and cannot be ambiguous.
   */
  async getAccountFor(cat: Cat): Promise<AccountResponse> {
    const rows = returnedRows<AccountRow>(
      await this.dataSource.query(
        `SELECT id, currency, balance_minor, updated_at
         FROM accounts
         WHERE cat_id = $1 AND currency = $2`,
        [cat.id, TREAT],
      ),
    )

    const account = rows[0]

    if (!account) {
      throw new AppError('ACCOUNT_NOT_FOUND', 'You do not have a treat wallet.')
    }

    return {
      id: account.id,
      currency: account.currency,
      // The `pg` driver hands bigint back as a string. This is the one place
      // that turns it into a number, and it throws rather than round.
      balanceMinor: crumbsFromDatabase(account.balance_minor),
      cat: { id: cat.id, handle: cat.handle, displayName: cat.displayName },
      updatedAt: account.updated_at.toISOString(),
    }
  }

  /** The account id for a cat, for the transfer path in phase 6. */
  async findAccountIdFor(catId: string): Promise<string | null> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(`SELECT id FROM accounts WHERE cat_id = $1 AND currency = $2`, [
        catId,
        TREAT,
      ]),
    )

    return rows[0]?.id ?? null
  }
}
