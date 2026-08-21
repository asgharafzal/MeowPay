import { Controller, Get } from '@nestjs/common'
import type { CatListResponse } from '@meowpay/shared'

import { CatsService } from './cats.service'

/**
 * GET /v1/demo/cats - the only endpoint with no guard on it.
 *
 * ## Why this exists
 *
 * The web app has a sign-in screen that is a cat picker. To show the picker it
 * needs the list of cats, and to read the real list it would need to already be
 * signed in. Chicken and egg.
 *
 * ## Why it is not just "make /v1/cats public"
 *
 * Because a list of every customer is exactly the sort of thing that should
 * need a signed-in caller. Weakening the real endpoint to serve a fake sign-in
 * would leave a hole behind long after the fake sign-in was gone.
 *
 * ## Why the name says "demo"
 *
 * So nobody has to guess whether it belongs in production. It exists only
 * because sign-in is not real, and it is deleted on the same day sign-in
 * becomes real. The README lists it under what was skipped and why.
 */
@Controller('demo')
export class DemoCatsController {
  constructor(private readonly cats: CatsService) {}

  @Get('cats')
  async list(): Promise<CatListResponse> {
    return { cats: await this.cats.listSendableCats() }
  }
}
