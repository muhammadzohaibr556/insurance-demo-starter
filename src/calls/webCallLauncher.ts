import { callMetadata, type CallLauncher, type CallRequest, type LaunchedWebCall, type RetellCallApi } from "./types.js";

// Default launcher: a Retell web call the developer joins from the browser.
// Creating the call does not connect anyone; the browser SDK joins it with
// the returned access token.
export class WebCallLauncher implements CallLauncher {
  readonly mode = "web";

  constructor(private readonly retell: RetellCallApi) {}

  async launch(request: CallRequest): Promise<LaunchedWebCall> {
    const webCall = await this.retell.createWebCall({
      agent_id: request.agentId,
      retell_llm_dynamic_variables: request.dynamicVariables,
      metadata: callMetadata(request),
    });
    return {
      callType: "web",
      callId: webCall.call_id,
      accessToken: webCall.access_token,
      webCall,
    };
  }
}
