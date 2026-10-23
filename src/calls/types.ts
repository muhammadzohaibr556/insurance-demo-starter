import type {
  CallCreatePhoneCallParams,
  CallCreateWebCallParams,
  CreateWebCallResponse,
  PhoneCallResponse,
} from "retell-sdk/resources/call";

export type CallMode = "web" | "phone";

// Which of our Retell agents a call uses. Sent as `metadata.agent` so
// webhooks can tell the calls apart.
export type CallAgent = "agent1" | "agent2" | "mock_insurer";

export interface CallRequest {
  agentId: string;
  agent: CallAgent;
  // Absent for the "Test mock insurer" call, which belongs to no lead.
  leadId?: string;
  dynamicVariables: Record<string, string>;
  // Phone mode only: the E.164 number to dial.
  toNumber?: string;
}

export interface LaunchedWebCall {
  callType: "web";
  callId: string;
  accessToken: string;
  // Retell's Create Web Call response, passed unchanged to the browser SDK
  // (it also needs transport, ice_servers and expires_at to connect).
  webCall: CreateWebCallResponse;
}

export interface LaunchedPhoneCall {
  callType: "phone";
  callId: string;
}

export type LaunchedCall = LaunchedWebCall | LaunchedPhoneCall;

export interface CallLauncher {
  readonly mode: CallMode;
  launch(request: CallRequest): Promise<LaunchedCall>;
}

// The slice of the Retell SDK client the launchers use, so tests can pass a
// fake instead of making real calls.
export interface RetellCallApi {
  createWebCall(body: CallCreateWebCallParams): Promise<CreateWebCallResponse>;
  createPhoneCall(body: CallCreatePhoneCallParams): Promise<PhoneCallResponse>;
}

export function callMetadata(request: CallRequest): Record<string, string> {
  return request.leadId ? { lead_id: request.leadId, agent: request.agent } : { agent: request.agent };
}
