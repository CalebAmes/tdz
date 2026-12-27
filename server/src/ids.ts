import { randomBytes } from "node:crypto";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"; // base32: safe in URLs, file names and on case-insensitive disks

/** A random id of `length` base32 characters (5 bits each; 10 characters = 50 bits). */
export function randomId(length = 10): string {
  let id = "";
  for (const byte of randomBytes(length)) id += ALPHABET[byte & 31];
  return id;
}

export const ID_PATTERN = /^[a-z2-7]{10}$/;
