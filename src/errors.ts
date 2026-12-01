/** An error whose message is safe and meant to be shown to the UI user. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** More fields of the response body, next to `error` */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
