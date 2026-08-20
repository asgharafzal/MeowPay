import { Body, Controller, Get, Param, Post, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { TransferResponse } from '@meowpay/shared'
import { CatAuthGuard } from '../auth/cat-auth.guard'
import { CurrentCat } from '../auth/current-cat.decorator'
import type { Cat } from '../cats/cat.entity'
import { IdempotencyKey } from '../idempotency/idempotency-key.decorator'
import { IdempotencyService } from '../idempotency/idempotency.service'
import { transferIdSchema } from '../common/validation/schemas'
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe'
import { createTransferSchema, type CreateTransferBody } from './transfer.dto'
import { TransferExecutionService } from './transfer-execution.service'
import { TransfersReadService } from './transfers-read.service'

@Controller('transfers')
@UseGuards(CatAuthGuard)
export class TransfersController {
  constructor(
    private readonly transfers: TransfersReadService,
    private readonly execution: TransferExecutionService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * POST /v1/transfers
   *
   * Send treats.
   *
   * 201 with the finished transfer, including both ledger legs - so the client
   * never has to make a second call to find out what actually happened.
   *
   * We answer only after the database transaction has committed. Telling a cat
   * "sent" before the commit returns would sometimes be a lie, and "sometimes
   * a lie" is not a property money software may have.
   */
  @Post()
  async create(
    @CurrentCat() cat: Cat,
    @IdempotencyKey() key: string,
    @Body(new ZodValidationPipe(createTransferSchema)) body: CreateTransferBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TransferResponse> {
    const command = {
      senderCatId: cat.id,
      toHandle: body.toHandle,
      amountMinor: body.amountMinor,
      currency: body.currency,
      note: body.note,
    }

    // Hash what the request MEANS, not the bytes it arrived as - so the same
    // payment typed with keys in a different order, or with `currency` left to
    // its default, still counts as the same request.
    const requestHash = this.idempotency.hashRequest({
      toHandle: command.toHandle,
      amountMinor: command.amountMinor,
      currency: command.currency,
      note: command.note,
    })

    const outcome = await this.execution.execute(command, {
      catId: cat.id,
      key,
      requestHash,
    })

    // The same status the first attempt got. A retry should be
    // indistinguishable from the original, except for this header - which
    // exists so a client or a test can tell that no new money moved.
    res.status(outcome.status)
    if (outcome.replayed) {
      res.setHeader('Idempotent-Replay', 'true')
    }

    return outcome.body
  }

  /**
   * GET /v1/transfers/:id
   *
   * The receipt. Shows both sides of the double entry side by side, which is
   * what makes the design visible rather than just claimed.
   *
   * The id is checked as a UUID before it reaches the database. A malformed
   * one would make Postgres raise a type error, and that would surface as a
   * 500 - our fault, for their bad input.
   */
  @Get(':id')
  async getOne(
    @Param('id', new ZodValidationPipe(transferIdSchema)) id: string,
    @CurrentCat() cat: Cat,
  ): Promise<TransferResponse> {
    return this.transfers.getTransfer(id, cat.id)
  }
}
