import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common'
import type { TransferResponse } from '@meowpay/shared'
import { CatAuthGuard } from '../auth/cat-auth.guard'
import { CurrentCat } from '../auth/current-cat.decorator'
import type { Cat } from '../cats/cat.entity'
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
  @HttpCode(201)
  async create(
    @CurrentCat() cat: Cat,
    @Body(new ZodValidationPipe(createTransferSchema)) body: CreateTransferBody,
  ): Promise<TransferResponse> {
    return this.execution.execute({
      senderCatId: cat.id,
      toHandle: body.toHandle,
      amountMinor: body.amountMinor,
      currency: body.currency,
      note: body.note,
    })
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
