import type { CallLauncher, CallMode, CallRequest, LaunchedCall } from "../../src/calls/types.js";

// Records launches and returns made-up calls; never talks to Retell.
export class FakeLauncher implements CallLauncher {
  launches: CallRequest[] = [];
  failWith: Error | null = null;
  private counter = 0;

  constructor(readonly mode: CallMode = "web") {}

  async launch(request: CallRequest): Promise<LaunchedCall> {
    if (this.failWith) throw this.failWith;
    this.launches.push(request);
    this.counter += 1;
    const callId = `call_test_${Date.now()}_${this.counter}_${Math.random().toString(36).slice(2, 8)}`;
    if (this.mode === "phone") return { callType: "phone", callId };
    return {
      callType: "web",
      callId,
      accessToken: `token_${this.counter}`,
      webCall: {
        call_id: callId,
        access_token: `token_${this.counter}`,
        transport: "gateway",
        ice_servers: [],
        expires_at: Date.now() + 60_000,
      },
    };
  }
}
