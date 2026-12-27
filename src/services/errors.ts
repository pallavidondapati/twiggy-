export class TwiggyError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode: number = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TwiggyError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function isTwiggyError(error: unknown): error is TwiggyError {
  return error instanceof TwiggyError;
}
