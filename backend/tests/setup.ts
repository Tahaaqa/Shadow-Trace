import mongoose from "mongoose";
import { env, validateEnv } from "../src/config/env";
import { connectDb } from "../src/config/db";
import { models } from "../src/models";

const dbNameFromUri = (uri: string): string => {
  const withoutQuery = uri.split("?")[0];
  const parts = withoutQuery.split("/");
  return parts[parts.length - 1] || "";
};

beforeAll(async () => {
  validateEnv();
  const dbName = dbNameFromUri(env.mongodbUri);
  if (!dbName.endsWith("_test")) {
    throw new Error(`Refusing to run tests against non-test database: ${dbName}`);
  }

  await connectDb();
  await Promise.all(Object.values(models).map((model) => model.init()));
});

beforeEach(async () => {
  const collections = Object.values(mongoose.connection.collections);
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
});

afterAll(async () => {
  await mongoose.connection.close();
});
