import cors from "cors";
import cookieParser from "cookie-parser";
import express, { Application } from "express";
import helmet from "helmet";
import { env } from "./config/env";
import { errorHandler } from "./middleware/errorHandler";
import { authRateLimiter } from "./middleware/rateLimit";
import authRoutes from "./routes/auth.routes";
import healthRoutes from "./routes/health.routes";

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

  app.use("/api", healthRoutes);
  app.use("/api/auth", authRoutes);

  app.use(errorHandler);

  return app;
};
