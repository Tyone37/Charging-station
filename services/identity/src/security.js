import {
  randomBytes,
  scrypt as derive,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { promisify } from "node:util";
const scrypt = promisify(derive);
export const hashToken = (token) =>
  createHash("sha256").update(token).digest("hex");
export const newSecret = () => randomBytes(32).toString("base64url");
export function equalSecret(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${key.toString("hex")}`;
}
export async function verifyPassword(password, value) {
  const [scheme, salt, encoded] = String(value).split("$");
  if (scheme !== "scrypt" || !salt || !/^[a-f0-9]{128}$/.test(encoded || ""))
    return false;
  const actual = await scrypt(password, salt, 64);
  return timingSafeEqual(actual, Buffer.from(encoded, "hex"));
}
