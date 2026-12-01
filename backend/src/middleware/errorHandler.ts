import { NextFunction, Request, Response } from "express";

export const errorHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  const isJsonSyntaxError =
    err instanceof SyntaxError &&
    "status" in err &&
    (err as { status?: number }).status === 400 &&
    "body" in err;

  if (isJsonSyntaxError) {
    res.status(400).json({ message: "Invalid JSON body" });
    return;
  }

  if (err && typeof err === "object" && "status" in err && typeof (err as { status: unknown }).status === "number") {
    const status = (err as { status: number }).status;
    const message = status >= 400 && status < 500 ? "Request error" : "Internal server error";
    res.status(status).json({ message });
    return;
  }

  res.status(500).json({ message: "Internal server error" });
};
