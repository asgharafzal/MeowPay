import { Module } from '@nestjs/common'

import { AuthModule } from '../auth/auth.module'
import { CatsController } from './cats.controller'
import { DemoCatsController } from './demo-cats.controller'
import { CatsService } from './cats.service'

@Module({
  imports: [AuthModule],
  controllers: [CatsController, DemoCatsController],
  providers: [CatsService],
  exports: [CatsService],
})
export class CatsModule {}
