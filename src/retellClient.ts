import Retell from "retell-sdk";
import type { RetellCallApi } from "./calls/types.js";
import { config } from "./config.js";
import { HttpError } from "./httpError.js";

let client: Retell | undefined;

// Created on first use so the server starts without a Retell key; placing a
// call without one fails with a clear message.
export function getRetellClient(): Retell {
  if (!config.RETELL_API_KEY) {
    throw new HttpError(503, "RETELL_API_KEY is not set; add it to .env to make Retell calls");
  }
  client ??= new Retell({ apiKey: config.RETELL_API_KEY });
  return client;
}

// Resolves the client per call, so a missing key only matters once a call
// is actually placed.
export const retellCallApi: RetellCallApi = {
  createWebCall: (body) => getRetellClient().call.createWebCall(body),
  createPhoneCall: (body) => getRetellClient().call.createPhoneCall(body),
};

export function verifyRetellSignature(rawBody: string, signature: string, apiKey: string): Promise<boolean> {
  return Retell.verify(rawBody, apiKey, signature);
}
