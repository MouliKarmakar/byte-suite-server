import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import { executeHandler } from "../controllers/executeController.js";

const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 30;
const hits = new Map<string, { count: number; resetAt: number }>();

/**
 * Simple per-IP fixed-window rate limiter to protect guest code execution.
 */
function guestExecuteRateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const entry = hits.get(ip);

  if (!entry || now >= entry.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    next();
    return;
  }

  if (entry.count >= MAX_REQUESTS_PER_WINDOW) {
    const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000);
    res.setHeader("Retry-After", String(retryAfterSec));
    res.status(429).json({
      error: { message: `Too many requests. Try again in ${retryAfterSec}s.` },
    });
    return;
  }

  entry.count += 1;
  next();
}

// Periodically prune expired rate-limit entries
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of hits) {
    if (now >= entry.resetAt) hits.delete(ip);
  }
}, WINDOW_MS).unref();

const executeRouter = Router();

executeRouter.post("/execute", guestExecuteRateLimit, executeHandler);

export default executeRouter;
