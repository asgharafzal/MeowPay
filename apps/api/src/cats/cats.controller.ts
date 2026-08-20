import { Controller, Get, UseGuards } from '@nestjs/common'
import type { CatListResponse } from '@meowpay/shared'

import { CatAuthGuard } from '../auth/cat-auth.guard'
import { CatsService } from './cats.service'

@Controller('cats')
@UseGuards(CatAuthGuard)
export class CatsController {
  constructor(private readonly cats: CatsService) {}

  /**
   * GET /v1/cats
   *
   * Behind the guard even though it is public-ish information. A list of every
   * customer is exactly the sort of thing that should need a signed-in caller,
   * not an open endpoint anyone can scrape.
   */
  @Get()
  async list(): Promise<CatListResponse> {
    return { cats: await this.cats.listSendableCats() }
  }
}
