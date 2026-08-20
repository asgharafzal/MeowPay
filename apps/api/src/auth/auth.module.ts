import { Module } from '@nestjs/common'
import { TypeOrmModule } from '@nestjs/typeorm'

import { Cat } from '../cats/cat.entity'
import { CatAuthGuard } from './cat-auth.guard'

@Module({
  imports: [TypeOrmModule.forFeature([Cat])],
  providers: [CatAuthGuard],
  exports: [CatAuthGuard, TypeOrmModule],
})
export class AuthModule {}
