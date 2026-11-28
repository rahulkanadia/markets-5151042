import crypto from "node:crypto";
import readline from "node:readline/promises";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const password = await rl.question("Enter moderator password: ");
rl.close();

if (!password || password.length < 10) {
  console.error("Use at least 10 characters.");
  process.exit(1);
}

const salt = crypto.randomBytes(16).toString("hex");
const hash = crypto.scryptSync(password, salt, 64).toString("hex");
const sessionSecret = crypto.randomBytes(32).toString("hex");

console.log("\nAdd these to .env.local and Vercel Environment Variables:\n");
console.log(`MODERATOR_PASSWORD_HASH="${salt}:${hash}"`);
console.log(`SESSION_SECRET="${sessionSecret}"\n`);