import { createParamDecorator, type ExecutionContext } from '@nestjs/common'

import type { Cat } from '../cats/cat.entity'
import type { AuthenticatedRequest } from './cat-auth.guard'

/**
 * Reads the cat that `CatAuthGuard` attached to the request.
 *
 *     @Get('me/account')
 *     getAccount(@CurrentCat() cat: Cat) { ... }
 *
 * Beats reaching into `request.cat` in every controller: the type is right,
 * and a reader can see at a glance which endpoints need a signed-in cat.
 *
 * Safe to type as non-optional because the guard runs first and throws if
 * there is no cat. If you use this decorator without the guard, you get
 * undefined - which is why the guard goes on the controller, not on
 * individual methods.
 */
export const CurrentCat = createParamDecorator((_data: unknown, context: ExecutionContext): Cat => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
  return request.cat
})
