import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

export interface BasicAuthCredentials {
  user: string;
  password: string;
}

// HTTP basic auth. Compares hashes so the comparison takes the same time
// whatever the input length.
export function basicAuth(credentials: BasicAuthCredentials): RequestHandler {
  const expected = digest(`${credentials.user}:${credentials.password}`);
  return (req, res, next) => {
    const header = req.headers.authorization ?? "";
    const match = /^Basic (.+)$/i.exec(header);
    const given = match?.[1] ? Buffer.from(match[1], "base64").toString("utf8") : "";
    if (given && timingSafeEqual(digest(given), expected)) {
      next();
      return;
    }
    res.set("WWW-Authenticate", 'Basic realm="Insurance demo", charset="UTF-8"');
    res.status(401).send("Authentication required");
  };
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
