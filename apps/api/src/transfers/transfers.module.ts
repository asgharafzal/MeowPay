import { Module } from '@nestjs/common'

import { AuthModule } from '../auth/auth.module'
import { TransfersController } from './transfers.controller'
import { TransfersReadService } from './transfers-read.service'

@Module({
  imports: [AuthModule],
  controllers: [TransfersController],
  providers: [TransfersReadService],
  exports: [TransfersReadService],
})
export class TransfersModule {}
