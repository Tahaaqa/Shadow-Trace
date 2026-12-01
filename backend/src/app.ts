import cors from "cors";
import express, { Application } from "express";
import healthRoutes from "./routes/health.routes";

export const createApp = (): Application => {
  const app = express();

  app.use(cors());
  app.use(express.json());

  app.use("/api", healthRoutes);

  return app;
};
