import type { CallCreatePhoneCallParams, CallCreateWebCallParams, CreateWebCallResponse, PhoneCallResponse } from "retell-sdk/resources/call";
import { describe, expect, it } from "vitest";
import { createCallLauncher, PhoneCallLauncher, WebCallLauncher, type RetellCallApi } from "../src/calls/index.js";
import { loadConfig } from "../src/config.js";

class FakeRetell implements RetellCallApi {
  webCalls: CallCreateWebCallParams[] = [];
  phoneCalls: CallCreatePhoneCallParams[] = [];

  async createWebCall(body: CallCreateWebCallParams): Promise<CreateWebCallResponse> {
    this.webCalls.push(body);
    return {
      call_id: "call_web_1",
      access_token: "token_1",
      transport: "gateway",
      ice_servers: [{ urls: "stun:stun.example.com:3478" }],
      expires_at: 1_800_000_000_000,
    };
  }

  async createPhoneCall(body: CallCreatePhoneCallParams): Promise<PhoneCallResponse> {
    this.phoneCalls.push(body);
    return { call_id: "call_phone_1" } as PhoneCallResponse;
  }
}

const agent1Request = {
  agentId: "agent_1",
  agent: "agent1" as const,
  leadId: "lead_1",
  dynamicVariables: { patient_first_name: "Jordan", clinic_name: "Lakeside" },
  toNumber: "+15555550100",
};

describe("WebCallLauncher", () => {
  it("creates a Retell web call with agent, dynamic variables and metadata", async () => {
    const retell = new FakeRetell();
    const launched = await new WebCallLauncher(retell).launch(agent1Request);

    expect(retell.webCalls).toEqual([
      {
        agent_id: "agent_1",
        retell_llm_dynamic_variables: { patient_first_name: "Jordan", clinic_name: "Lakeside" },
        metadata: { lead_id: "lead_1", agent: "agent1" },
      },
    ]);
    expect(retell.phoneCalls).toHaveLength(0);
    expect(launched).toMatchObject({ callType: "web", callId: "call_web_1", accessToken: "token_1" });
    expect(launched.webCall.transport).toBe("gateway");
  });

  it("omits lead_id for the mock insurer test call", async () => {
    const retell = new FakeRetell();
    await new WebCallLauncher(retell).launch({ agentId: "agent_mock", agent: "mock_insurer", dynamicVariables: {} });

    expect(retell.webCalls[0]?.metadata).toEqual({ agent: "mock_insurer" });
  });
});

describe("PhoneCallLauncher", () => {
  it("dials the lead from the Retell number with the agent override", async () => {
    const retell = new FakeRetell();
    const launched = await new PhoneCallLauncher(retell, "+15555550199").launch(agent1Request);

    expect(retell.phoneCalls).toEqual([
      {
        from_number: "+15555550199",
        to_number: "+15555550100",
        override_agent_id: "agent_1",
        retell_llm_dynamic_variables: { patient_first_name: "Jordan", clinic_name: "Lakeside" },
        metadata: { lead_id: "lead_1", agent: "agent1" },
      },
    ]);
    expect(launched).toEqual({ callType: "phone", callId: "call_phone_1" });
  });

  it("refuses to launch without a number to dial", async () => {
    const launcher = new PhoneCallLauncher(new FakeRetell(), "+15555550199");
    await expect(launcher.launch({ ...agent1Request, toNumber: undefined })).rejects.toThrow(/number to dial/);
  });
});

describe("createCallLauncher", () => {
  it("uses web calls by default", () => {
    const launcher = createCallLauncher(loadConfig({}), new FakeRetell());
    expect(launcher).toBeInstanceOf(WebCallLauncher);
    expect(launcher.mode).toBe("web");
  });

  it("uses phone calls when CALL_MODE=phone", () => {
    const config = loadConfig({ CALL_MODE: "phone", RETELL_FROM_NUMBER: "+15555550199" });
    const launcher = createCallLauncher(config, new FakeRetell());
    expect(launcher).toBeInstanceOf(PhoneCallLauncher);
    expect(launcher.mode).toBe("phone");
  });
});
