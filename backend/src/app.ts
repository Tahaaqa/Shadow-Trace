import cors from "cors";
import cookieParser from "cookie-parser";
import express, { Application } from "express";
import helmet from "helmet";
import { env } from "./config/env";
import { errorHandler } from "./middleware/errorHandler";
import { apiRateLimiter, authRateLimiter } from "./middleware/rateLimit";
import adminRoutes from "./routes/admin.routes";
import authRoutes from "./routes/auth.routes";
import healthRoutes from "./routes/health.routes";
import investigationsRoutes from "./routes/investigations.routes";
import scansRoutes from "./routes/scans.routes";

export const createApp = (): Application => {
  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin: env.corsOrigin,
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: "10kb" }));

  app.use("/api/auth/register", authRateLimiter);
  app.use("/api/auth/login", authRateLimiter);
  app.use("/api/auth/refresh", authRateLimiter);
  app.use("/api/investigations", apiRateLimiter);
  app.use("/api/scans", apiRateLimiter);
  app.use("/api/admin", apiRateLimiter);

  app.use("/api", healthRoutes);
  app.use("/api/auth", authRoutes);
  app.use("/api/investigations", investigationsRoutes);
  app.use("/api/scans", scansRoutes);
  app.use("/api/admin", adminRoutes);

  app.use(errorHandler);

  return app;
};
