export class AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function log(
  event: string,
  fields: Record<string, string | number | boolean> = {},
): void {
  console.log(JSON.stringify({ event, ...fields }));
}
