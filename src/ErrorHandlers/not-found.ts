import type { Request, Response, NextFunction } from "express";

/**
 * Handles unmatched routes by forwarding a 404 error to the central error handler.
 */
export function notFound(req: Request, _res: Response, next: NextFunction): void {
  const err = new Error(`Route not found: ${req.method} ${req.originalUrl}`) as Error & {
    statusCode?: number;
  };
  err.statusCode = 404;
  next(err);
}
