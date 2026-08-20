import { Controller, Get, Query, UseGuards } from '@nestjs/common'
import {
  type AccountResponse,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  type TransactionListResponse,
} from '@meowpay/shared'
import { z } from 'zod'

import { AccountsService } from '../accounts/accounts.service'
import { CatAuthGuard } from '../auth/cat-auth.guard'
import { CurrentCat } from '../auth/current-cat.decorator'
import type { Cat } from '../cats/cat.entity'
import { AppError } from '../common/errors/app-error'
import { cursorSchema } from '../common/validation/schemas'
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe'
import { TransfersReadService } from '../transfers/transfers-read.service'

/**
 * Query rules for the history page.
 *
 * `limit` is capped at 100 rather than trusted. Without a cap, `?limit=1000000`
 * is a one-line way to make the server build a huge response and run out of
 * memory - and it costs the caller nothing to send.
 */
const transactionQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int('limit must be a whole number.')
    .min(1, 'limit must be at least 1.')
    .max(MAX_PAGE_SIZE, `limit may not be more than ${MAX_PAGE_SIZE}.`)
    .default(DEFAULT_PAGE_SIZE),
  cursor: cursorSchema.optional(),
})

@Controller('me')
@UseGuards(CatAuthGuard)
export class MeController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly transfers: TransfersReadService,
  ) {}

  /** GET /v1/me/account - the signed-in cat's balance. */
  @Get('account')
  async getAccount(@CurrentCat() cat: Cat): Promise<AccountResponse> {
    return this.accounts.getAccountFor(cat)
  }

  /**
   * GET /v1/me/transactions?limit=20&cursor=<last id you saw>
   *
   * There is no `accountId` parameter, and that is on purpose. The account is
   * derived from the signed-in cat, so there is no version of this endpoint
   * where changing a number in the URL reads somebody else's statement.
   * A parameter you never accept is a check you can never forget.
   */
  @Get('transactions')
  async getTransactions(
    @CurrentCat() cat: Cat,
    @Query(new ZodValidationPipe(transactionQuerySchema))
    query: z.infer<typeof transactionQuerySchema>,
  ): Promise<TransactionListResponse> {
    const accountId = await this.accounts.findAccountIdFor(cat.id)

    if (!accountId) {
      throw new AppError('ACCOUNT_NOT_FOUND', 'You do not have a treat wallet.')
    }

    return this.transfers.listTransactions(accountId, query.limit, query.cursor ?? null)
  }
}
