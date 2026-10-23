// Lead page: start and hang up a Retell web call in the browser, then wait
// for the lead's status to change (Retell's webhooks drive that) and reload.
//
// The Retell browser SDK creates the call itself (POST /v3/create-web-call).
// Its custom `fetch` sends that request to our backend instead, which creates
// the call with the real API key, the lead's dynamic variables and metadata,
// and returns Retell's response unchanged. No Retell key reaches the browser.
import { RetellClient } from "https://cdn.jsdelivr.net/npm/retell-client-js-sdk@3.0.3/+esm";

const POLL_MS = 3000;
// After this long with no status change, hint that webhooks may not arrive.
const WEBHOOK_HINT_MS = 90_000;

const STATE_LABELS = {
  connecting: "Connecting…",
  live: "Live: talk now",
  ended: "Call ended",
};

const widget = document.querySelector("[data-web-call]");
if (widget) setUpCallWidget(widget);

const pollSection = document.querySelector("[data-poll-status]");
if (pollSection) {
  const { leadUrl, status } = pollSection.dataset;
  waitForStatusChange(leadUrl, status, pollSection.querySelector("[data-poll-note]"));

  // A web call that Retell never reported as started (e.g. the page was
  // closed before joining) can be marked failed by hand.
  const abandonButton = pollSection.querySelector("[data-abandon]");
  abandonButton?.addEventListener("click", async () => {
    abandonButton.disabled = true;
    await abandonCall(leadUrl, abandonButton.dataset.callId, "marked as not joined from the dashboard");
    window.location.reload();
  });
}

async function abandonCall(leadUrl, callId, reason) {
  try {
    await fetch(`${leadUrl}/calls/${encodeURIComponent(callId)}/abandon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason.slice(0, 200) }),
      credentials: "same-origin",
    });
  } catch {
    // The webhook will still settle it eventually.
  }
}

function setUpCallWidget(root) {
  const startButton = root.querySelector("[data-start]");
  const hangupButton = root.querySelector("[data-hangup]");
  const stateLabel = root.querySelector("[data-call-state]");
  const errorLine = root.querySelector("[data-call-error]");
  const note = root.querySelector("[data-call-note]");
  const { createUrl, leadUrl, agentId } = root.dataset;

  const client = new RetellClient({
    key: "unused", // our backend holds the real key
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v3/create-web-call") {
        return fetch(createUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: init?.body,
          credentials: "same-origin",
        });
      }
      // Anything else (e.g. stopping a call cancelled before it connected)
      // is not needed: an unjoined web call times out on its own.
      return new Response(null, { status: 204 });
    },
  });

  let call = null;
  let reachedLive = false;
  let lastError = "";

  const setState = (state) => {
    stateLabel.textContent = STATE_LABELS[state] ?? state;
    stateLabel.dataset.state = state;
    const active = state === "connecting" || state === "live";
    startButton.disabled = active || state === "ended";
    hangupButton.disabled = !active;
  };

  const showError = (message) => {
    lastError = message;
    errorLine.textContent = message;
    errorLine.hidden = false;
  };

  startButton.addEventListener("click", () => {
    errorLine.hidden = true;
    reachedLive = false;
    lastError = "";
    setState("connecting");
    // Called from the click, so the browser can ask for the microphone.
    call = client.createWebCall({
      agent_id: agentId, // our backend picks the agent; this is ignored
      hooks: {
        onStatus: (status) => {
          if (status === "live") reachedLive = true;
          setState(status);
        },
        onError: (error) => showError(errorMessage(error)),
        onEnd: () => {
          if (reachedLive) {
            setState("ended");
            note.hidden = false;
            waitForStatusChange(leadUrl, "INTAKE_CALLING", note);
            return;
          }
          // Never connected. If the call was created, tell our backend so
          // the lead does not wait for a webhook about a call nobody joined.
          setState("Call did not start");
          const callId = call?.callId;
          if (!callId) {
            // Not created: the backend already moved the lead back.
            setTimeout(() => window.location.reload(), 2500);
            return;
          }
          abandonCall(leadUrl, callId, lastError || "connection ended before the call went live").finally(() =>
            setTimeout(() => window.location.reload(), 2500),
          );
        },
      },
    });
    call.ready.catch(() => {
      // onError shows the problem and onEnd handles the rest.
    });
  });

  hangupButton.addEventListener("click", () => {
    call?.end();
  });

  window.addEventListener("beforeunload", () => {
    call?.end();
  });
}

// Polls the lead until its status differs from `status`, then reloads.
function waitForStatusChange(leadUrl, status, note) {
  const startedAt = Date.now();
  if (note) note.textContent = "Waiting for Retell's call analysis… the page refreshes when the lead's status changes.";

  const poll = async () => {
    try {
      const response = await fetch(leadUrl, { credentials: "same-origin" });
      if (response.ok) {
        const lead = await response.json();
        if (lead.status !== status) {
          window.location.reload();
          return;
        }
      }
    } catch {
      // Network blip: try again next tick.
    }
    if (note && Date.now() - startedAt > WEBHOOK_HINT_MS) {
      note.textContent =
        "Still waiting for Retell's webhook. Check that ngrok is running and the Retell webhook URL is {PUBLIC_BASE_URL}/webhooks/retell.";
    }
    setTimeout(poll, POLL_MS);
  };
  setTimeout(poll, POLL_MS);
}

function errorMessage(error) {
  if (error?.name === "NotAllowedError") return "Microphone access was blocked. Allow the microphone and try again.";
  const body = error?.body;
  if (body && typeof body === "object" && "message" in body) return String(body.message);
  return error?.message ?? String(error);
}
