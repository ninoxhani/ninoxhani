// Application errors carry a stable `code` (mapped to an i18n key on the client) and an HTTP status.
export class AppError extends Error {
  /**
   * @param {string} code e.g. 'INSUFFICIENT_BALANCE'
   * @param {number} [status]
   * @param {string} [message]
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, status = 400, message = code, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (code, message, details) => new AppError(code, 400, message, details);
export const unauthorized = (code = 'UNAUTHORIZED', message = 'Login required') =>
  new AppError(code, 401, message);
export const forbidden = (code = 'FORBIDDEN', message = 'Forbidden') => new AppError(code, 403, message);
export const notFound = (code = 'NOT_FOUND', message = 'Not found') => new AppError(code, 404, message);
export const conflict = (code, message, details) => new AppError(code, 409, message, details);
export const unprocessable = (code, message, details) => new AppError(code, 422, message, details);
