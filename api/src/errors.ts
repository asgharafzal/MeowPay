export type ErrorCode =
  | "INVALID_AMOUNT"
  | "SELF_TRANSFER"
  | "CAT_NOT_FOUND"
  | "INSUFFICIENT_FUNDS"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "IDEMPOTENCY_CONFLICT";

const STATUS: Record<ErrorCode, number> = {
  INVALID_AMOUNT: 400,
  SELF_TRANSFER: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  CAT_NOT_FOUND: 404,
  INSUFFICIENT_FUNDS: 422,
  IDEMPOTENCY_CONFLICT: 422,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
    this.statusCode = STATUS[code];
  }
}
