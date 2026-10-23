import { config as loadDotenv } from "dotenv";
import { z } from "zod";

loadDotenv({ quiet: true });

// Treat empty values in .env ("RETELL_API_KEY=") as not set.
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/, "must be an E.164 phone number, e.g. +15555550100");

const envSchema = z
  .object({
    // Retell. The key is optional at startup so the server runs before it
    // exists; the code that places calls checks for it.
    RETELL_API_KEY: optional(z.string()),
    // web: Retell web calls joined from the dashboard (default, no numbers).
    // phone: real outbound calls from RETELL_FROM_NUMBER (optional add-on).
    CALL_MODE: z.enum(["web", "phone"]).default("web"),
    RETELL_FROM_NUMBER: optional(e164),
    AGENT1_ID: z.string().default("agent_28767841ab708b5c772e07a464"),
    AGENT2_ID: z.string().default("agent_653dbea7d88703ed105463fbb9"),
    MOCK_INSURER_AGENT_ID: z.string().default("agent_0c5718591faf245d609d4af1ec"),
    MOCK_INSURER_NUMBER: optional(e164),
    PUBLIC_BASE_URL: optional(z.url()),

    ELIGIBILITY_ADAPTER: z.enum(["mock", "stedi"]).default("mock"),
    STEDI_TEST_API_KEY: optional(z.string()),

    CLINIC_NAME: z.string().default("Lakeside Behavioral Health"),
    CLINIC_NPI: z.string().regex(/^\d{10}$/, "must be 10 digits").default("1999999984"),
    CLINIC_TIN: z.string().default("00-0000000"),
    CLINIC_CALLBACK: optional(e164),

    // Optional basic auth for the dashboard and lead routes (set both). Use it
    // whenever the app is reachable through ngrok.
    DASHBOARD_USER: optional(z.string()),
    DASHBOARD_PASSWORD: optional(z.string()),

    DATABASE_URL: z.string().default("file:./demo.db"),
    PORT: z.coerce.number().int().positive().default(3000),
  })
  .superRefine((env, ctx) => {
    if (env.CALL_MODE === "phone" && !env.RETELL_FROM_NUMBER) {
      ctx.addIssue({
        code: "custom",
        path: ["RETELL_FROM_NUMBER"],
        message: "is required when CALL_MODE=phone",
      });
    }
    if (Boolean(env.DASHBOARD_USER) !== Boolean(env.DASHBOARD_PASSWORD)) {
      ctx.addIssue({
        code: "custom",
        path: ["DASHBOARD_PASSWORD"],
        message: "DASHBOARD_USER and DASHBOARD_PASSWORD must be set together",
      });
    }
    if (env.ELIGIBILITY_ADAPTER === "stedi" && !env.STEDI_TEST_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["STEDI_TEST_API_KEY"],
        message: "is required when ELIGIBILITY_ADAPTER=stedi",
      });
    }
  });

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}

export const config = loadConfig();
