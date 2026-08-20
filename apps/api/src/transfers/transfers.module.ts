import { Module } from '@nestjs/common'

import { AuthModule } from '../auth/auth.module'
import { IdempotencyModule } from '../idempotency/idempotency.module'
import { TransfersController } from './transfers.controller'
import { TransferExecutionService } from './transfer-execution.service'
import { TransfersReadService } from './transfers-read.service'

@Module({
  imports: [AuthModule, IdempotencyModule],
  controllers: [TransfersController],
  providers: [TransfersReadService, TransferExecutionService],
  exports: [TransfersReadService, TransferExecutionService],
})
export class TransfersModule {}
