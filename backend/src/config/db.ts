import mongoose from "mongoose";
import { env } from "./env";

export const connectDb = async (): Promise<void> => {
  try {
    await mongoose.connect(env.mongodbUri);
    console.log("MongoDB connected");
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("MongoDB connection failed:", message);
    process.exit(1);
  }
};
