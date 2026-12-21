import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';

export function apiNotFound(_req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
}

export function errorHandler(log = console) {
  // Express recognises error handlers by their 4 arguments.
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    if (res.headersSent) return;
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid input',
          details: { issues: err.issues.map((i) => ({ path: i.path, message: i.message, code: i.code })) },
        },
      });
    }
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Malformed JSON body' } });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Body too large' } });
    }
    // Errors from Express itself (e.g. static file not found) carry a 4xx status.
    const status = Number(err?.status ?? err?.statusCode);
    if (status >= 400 && status < 500) {
      return res.status(status).json({ error: { code: status === 404 ? 'NOT_FOUND' : `HTTP_${status}`, message: 'Request error' } });
    }
    log.error('[error]', req.method, req.originalUrl, err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Internal server error' } });
  };
}
