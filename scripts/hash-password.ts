import { hashPassword } from "../src/lib/crypto.js";
import { createInterface } from "node:readline/promises";

const rl = createInterface({ input: process.stdin, output: process.stderr });
const pw = await rl.question("New Promo Studio password (12+ characters): ");
rl.close();
if (pw.length < 12) {
  console.error("Too short.");
  process.exit(1);
}
console.log(hashPassword(pw));
