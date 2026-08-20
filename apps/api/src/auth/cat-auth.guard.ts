import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { InjectRepository } from '@nestjs/typeorm'
import type { Request } from 'express'
import { Repository } from 'typeorm'

import { Cat } from '../cats/cat.entity'
import { AppError } from '../common/errors/app-error'

/** A request that has been through the guard carries the cat it belongs to. */
export interface AuthenticatedRequest extends Request {
  cat: Cat
}

const CAT_ID_HEADER = 'x-cat-id'

// A v7 UUID, in the shape Postgres prints it.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * "Who is making this request?"
 *
 * The caller sends `X-Cat-Id: <uuid>` and we look the cat up. That is a
 * stand-in for a signed token, and it is written as a real Nest guard on
 * purpose: swapping it for a JWT means changing what happens inside
 * `canActivate`, and nothing else in the codebase moves.
 *
 * Two things this is NOT, and the README says so plainly:
 *   - it is not authentication. Anyone who knows a cat's UUID can act as
 *     that cat. There is no secret, so there is nothing to verify.
 *   - it is not safe for production. It is a demo login screen.
 *
 * What it IS is the correct shape: a guard that runs before the controller,
 * that either attaches a known cat to the request or refuses it, so no
 * controller ever has to ask "and who is this, again?".
 */
@Injectable()
export class CatAuthGuard implements CanActivate {
  constructor(
    @InjectRepository(Cat)
    private readonly cats: Repository<Cat>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
    const catId = request.header(CAT_ID_HEADER)

    if (!catId) {
      throw new AppError('UNAUTHENTICATED', `Send an ${CAT_ID_HEADER} header to say who you are.`)
    }

    // Check the shape before touching the database. A malformed uuid would
    // make Postgres raise a type error, which would surface as a 500 - our
    // fault, for their bad input.
    if (!UUID.test(catId)) {
      throw new AppError('UNAUTHENTICATED', 'That is not a valid cat id.')
    }

    const cat = await this.cats.findOne({ where: { id: catId } })

    if (!cat) {
      // Deliberately the same 401 and the same wording as a malformed id.
      //
      // A 404 "no such cat" here would turn this endpoint into a lookup
      // service: send a UUID, learn whether that customer exists. Same answer
      // for "wrong shape" and "no such cat" means the endpoint tells an
      // outsider nothing they did not already know.
      throw new AppError('UNAUTHENTICATED', 'That is not a valid cat id.')
    }

    request.cat = cat
    return true
  }
}
