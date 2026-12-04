import { createApp } from "./app";
import { connectDb } from "./config/db";
import { env, validateEnv } from "./config/env";
import { models } from "./models";
import { recoverInterruptedScans } from "./services/scan.service";

const start = async (): Promise<void> => {
  validateEnv();
  await connectDb();
  await Promise.all(Object.values(models).map((model) => model.init()));
  console.log("Models initialized, indexes ready");
  const recovered = await recoverInterruptedScans();
  if (recovered > 0) {
    console.log(`Recovered ${recovered} interrupted scan(s)`);
  }

  const app = createApp();
  app.listen(env.port, () => {
    console.log(`API listening on port ${env.port}`);
  });
};

start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Failed to start server:", message);
  process.exit(1);
});
