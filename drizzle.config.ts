import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";

config({ path: ".env.local" });
config({ path: ".env" });

// Drizzle migrations prefer Neon's direct (non-pooled) endpoint
const rawUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || "";
const directUrl = rawUrl.replace("-pooler.", ".");

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: directUrl,
  },
});