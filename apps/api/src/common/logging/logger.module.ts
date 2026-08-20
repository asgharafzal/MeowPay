import { Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { LoggerModule as PinoLoggerModule } from 'nestjs-pino'

import { REQUEST_ID_HEADER, resolveRequestId } from '../request-context/request-id'

/**
 * Structured logging.
 *
 * A normal log line is a sentence for a person:
 *
 *     Transfer completed for whiskers, 50 treats
 *
 * You can read it. You cannot search it. "Show me every transfer over 100
 * treats that failed today" is a person with grep and twenty minutes.
 *
 * A structured line is an object for a machine:
 *
 *     {"level":30,"requestId":"req_8f3a...","msg":"transfer completed",
 *      "amountMinor":5000,"durationMs":18}
 *
 * Now every field is a real field, and that question is one line:
 *
 *     docker compose logs api | jq 'select(.statusCode >= 400)'
 *
 * It is also the exact shape Datadog, Grafana Loki and CloudWatch expect, so
 * this moves to a real log platform with no code changes.
 */
@Module({
  imports: [
    PinoLoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const pretty = config.getOrThrow<string>('LOG_FORMAT') === 'pretty'

        return {
          pinoHttp: {
            level: config.getOrThrow<string>('LOG_LEVEL'),

            /**
             * Mint the request id, and put it on the response before anything
             * else runs - so even a request that dies early comes back with an
             * id the caller can quote.
             */
            genReqId: (req: IncomingMessage, res: ServerResponse): string => {
              const id = resolveRequestId(req.headers[REQUEST_ID_HEADER])
              res.setHeader('X-Request-Id', id)
              return id
            },

            // Put the id at the TOP level of every request line, as
            // `requestId`. Nested under `req.id` it still works, but every
            // search then has to know the shape:
            //     select(.req.id == "...")   vs   select(.requestId == "...")
            // The flat one is what a person types at 3am.
            customProps: (req) => ({ requestId: (req as { id?: string }).id }),

            /**
             * Never write these to a log file.
             *
             * Logs get copied, shipped to third parties, and pasted into chat.
             * A token in a log is a token in a dozen places you did not
             * choose. The X-Cat-Id header is kept, because it is an
             * identifier, not a credential - and it is how we find a
             * customer's requests.
             */
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'req.headers["set-cookie"]',
                'req.headers["x-api-key"]',
                'res.headers["set-cookie"]',
              ],
              censor: '[redacted]',
            },

            /**
             * A 4xx is the client being told no - a warning at most.
             * A 5xx is us being broken - an error.
             * Mixing them makes an alert on "error count" useless, because a
             * hundred cats mistyping an amount looks like an outage.
             */
            customLogLevel: (_req, res, err) => {
              if (err ?? res.statusCode >= 500) return 'error'
              if (res.statusCode >= 400) return 'warn'
              return 'info'
            },

            autoLogging: {
              // The health check runs every few seconds forever. Left in, it
              // drowns everything worth reading.
              ignore: (req: IncomingMessage) => req.url === '/healthz',
            },

            // Keep only the fields we would actually search on. The default
            // serialiser writes the whole request object, which is mostly
            // noise and grows the log bill.
            serializers: {
              // No `id` here - it is already the top-level `requestId`, and
              // the same value twice on every line is just bulk.
              req: (req: { method: string; url: string }) => ({
                method: req.method,
                url: req.url,
              }),
              res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
            },

            // Colourful, readable lines while developing. One JSON object per
            // line in production, because that is what log tools parse.
            ...(pretty
              ? {
                  transport: {
                    target: 'pino-pretty',
                    options: {
                      singleLine: false,
                      colorize: true,
                      translateTime: 'HH:MM:ss.l',
                      ignore: 'pid,hostname',
                      messageFormat: '[{requestId}] {msg}',
                      // Errors are already summarised by the exception filter.
                      errorLikeObjectKeys: [],
                    },
                  },
                }
              : {}),
          },
        }
      },
    }),
  ],
})
export class LoggingModule {}
