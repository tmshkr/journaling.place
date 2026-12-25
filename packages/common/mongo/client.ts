import { env } from "@repo/env";
import { MongoClient } from "mongodb";
export const mongoClient = new MongoClient(env.MONGO_URI);
mongoClient.connect().then(() => {
  console.log("Connected to MongoDB");
});
