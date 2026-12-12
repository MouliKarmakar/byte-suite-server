import type { Request, Response, NextFunction } from "express";
import {
  executeCode,
  isSupportedLanguage,
  LANGUAGE_RUNNERS,
  MAX_CODE_BYTES,
} from "../services/executeService.js";

/**
 * Validates the execution payload and delegates execution to executeService.
 */
export async function executeHandler(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { language, code } = req.body ?? {};

    if (typeof language !== "string" || !isSupportedLanguage(language)) {
      const supported = Object.keys(LANGUAGE_RUNNERS).join(", ");
      res.status(400).json({
        error: { message: `Unsupported language. Supported: ${supported}` },
      });
      return;
    }

    if (typeof code !== "string" || code.trim().length === 0) {
      res.status(400).json({
        error: { message: "Code must be a non-empty string." },
      });
      return;
    }

    if (Buffer.byteLength(code, "utf8") > MAX_CODE_BYTES) {
      res.status(400).json({
        error: { message: `Code exceeds maximum size of ${MAX_CODE_BYTES / 1024} KB.` },
      });
      return;
    }

    const result = await executeCode(language, code);
    res.status(200).json(result);
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr?.code === "ENOENT") {
      res.status(503).json({
        error: {
          message: `Compiler or runtime "${nodeErr.path ?? "unknown"}" is not installed on the server.`,
        },
      });
      return;
    }
    next(err);
  }
}
