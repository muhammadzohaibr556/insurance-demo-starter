import Retell from "retell-sdk";
import type { RetellCallApi } from "./calls/types.js";
import { config } from "./config.js";

let client: Retell | undefined;

// Created on first use so the server starts without a Retell key; placing a
// call without one fails with a clear message.
export function getRetellClient(): Retell {
  if (!config.RETELL_API_KEY) {
    throw new Error("RETELL_API_KEY is not set; add it to .env to make Retell calls");
  }
  client ??= new Retell({ apiKey: config.RETELL_API_KEY });
  return client;
}

export function getRetellCallApi(): RetellCallApi {
  const calls = getRetellClient().call;
  return {
    createWebCall: (body) => calls.createWebCall(body),
    createPhoneCall: (body) => calls.createPhoneCall(body),
  };
}
