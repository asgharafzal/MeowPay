import { Controller, Get, Param, UseGuards } from '@nestjs/common'
import type { TransferResponse } from '@meowpay/shared'
import { CatAuthGuard } from '../auth/cat-auth.guard'
import { CurrentCat } from '../auth/current-cat.decorator'
import type { Cat } from '../cats/cat.entity'
import { transferIdSchema } from '../common/validation/schemas'
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe'
import { TransfersReadService } from './transfers-read.service'

@Controller('transfers')
@UseGuards(CatAuthGuard)
export class TransfersController {
  constructor(private readonly transfers: TransfersReadService) {}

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
