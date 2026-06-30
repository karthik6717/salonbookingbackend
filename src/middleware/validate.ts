import { Request, Response, NextFunction } from 'express';
import { ZodError, ZodSchema } from 'zod';
import { HttpError } from '../utils/errors';
import { isProd } from '../config';

type Source = 'body' | 'query' | 'params';

function formatErrorDetails(err: unknown) {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.stack ?? err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function validate(schema: ZodSchema, source: Source = 'body') {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      return next(new HttpError(400, 'VALIDATION_ERROR', 'Invalid input', result.error.flatten()));
    }
    Object.defineProperty(req, source, {
      value: result.data,
      configurable: true,
      enumerable: true,
      writable: true,
    });
    return next();
  };
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, details: err.details },
    });
  }
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: err.flatten() },
    });
  }
  // eslint-disable-next-line no-console
  console.error('[unhandled]', err);
  return res.status(500).json({
    error: {
      code: 'INTERNAL',
      message: 'Internal server error',
      details: isProd ? undefined : formatErrorDetails(err),
    },
  });
}

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
}
