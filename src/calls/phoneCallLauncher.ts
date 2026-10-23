import { callMetadata, type CallLauncher, type CallRequest, type LaunchedPhoneCall, type RetellCallApi } from "./types.js";

// Optional launcher (CALL_MODE=phone): Retell dials `toNumber` from our
// purchased Retell number.
export class PhoneCallLauncher implements CallLauncher {
  readonly mode = "phone";

  constructor(
    private readonly retell: RetellCallApi,
    private readonly fromNumber: string,
  ) {}

  async launch(request: CallRequest): Promise<LaunchedPhoneCall> {
    if (!request.toNumber) {
      throw new Error(`Phone call for ${request.agent} needs a number to dial`);
    }
    const call = await this.retell.createPhoneCall({
      from_number: this.fromNumber,
      to_number: request.toNumber,
      override_agent_id: request.agentId,
      retell_llm_dynamic_variables: request.dynamicVariables,
      metadata: callMetadata(request),
    });
    return { callType: "phone", callId: call.call_id };
  }
}
