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
  idle: "Start call",
  connecting: "Connecting…",
  live: "Live",
  ended: "Call ended",
  failed: "Call didn't start",
};

const widget = document.querySelector("[data-web-call]");
if (widget) setUpCallWidget(widget);

const pollSection = document.querySelector("[data-poll-status]");
if (pollSection) {
  const { leadUrl, status } = pollSection.dataset;
  // Call pages show progress notes and the webhook hint; other waits
  // (eligibility check) just refresh when the status changes.
  const note = pollSection.querySelector("[data-poll-note]");
  waitForStatusChange(leadUrl, status, note, { webhookHint: Boolean(note) });

  // A web call that Retell never reported as started (e.g. the page was
  // closed before joining) can be marked failed by hand.
  const abandonButton = pollSection.querySelector("[data-abandon]");
  abandonButton?.addEventListener("click", async () => {
    abandonButton.disabled = true;
    await abandonCall(leadUrl, abandonButton.dataset.callId, "marked as not joined from the dashboard");
    window.location.reload();
  });
}

function setUpCallWidget(root) {
  const button = root.querySelector("[data-call-button]");
  const stateLabel = root.querySelector("[data-call-state]");
  const timer = root.querySelector("[data-call-timer]");
  const meter = root.querySelector("[data-meter]");
  const bars = [...meter.querySelectorAll("span")];
  const speaker = root.querySelector("[data-speaker]");
  const errorLine = root.querySelector("[data-call-error]");
  const note = root.querySelector("[data-call-note]");
  const { createUrl, leadUrl, agentId } = root.dataset;
  const agentName = root.dataset.agentName || "The agent";
  // Lead calls refresh once the lead leaves this status; the mock insurer
  // test call has no lead.
  const waitStatus = root.dataset.waitStatus || "INTAKE_CALLING";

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
  let timerHandle = null;
  const levels = new Array(bars.length).fill(0);

  const setState = (state) => {
    stateLabel.textContent = STATE_LABELS[state] ?? state;
    const active = state === "connecting" || state === "live";
    button.dataset.mode = active ? "hangup" : "start";
    button.setAttribute("aria-label", active ? "Hang up" : "Start call");
    button.innerHTML = `<i class="ti ${active ? "ti-phone-off" : "ti-phone"}" aria-hidden="true"></i>`;
    button.disabled = state === "ended" || state === "failed";
    meter.classList.toggle("active", state === "live");
    if (state === "live") startTimer();
    if (!active) stopTimer();
  };

  const startTimer = () => {
    if (timerHandle) return;
    const startedAt = Date.now();
    timer.hidden = false;
    const tick = () => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      timer.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    };
    tick();
    timerHandle = setInterval(tick, 1000);
  };

  const stopTimer = () => {
    clearInterval(timerHandle);
    timerHandle = null;
  };

  // Scrolling volume meter from the SDK's analyser samples.
  const showLevel = (samples) => {
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const rms = Math.sqrt(sum / Math.max(samples.length, 1));
    levels.shift();
    levels.push(Math.min(1, rms * 4));
    bars.forEach((bar, index) => {
      bar.style.height = `${4 + Math.round(levels[index] * 30)}px`;
    });
  };

  const showError = (message) => {
    lastError = message;
    errorLine.textContent = message;
    errorLine.hidden = false;
  };

  const start = () => {
    errorLine.hidden = true;
    reachedLive = false;
    lastError = "";
    setState("connecting");
    speaker.textContent = "Allow the microphone if your browser asks.";
    // Called from the click, so the browser can ask for the microphone.
    call = client.createWebCall({
      agent_id: agentId, // our backend picks the agent; this is ignored
      audio: { emitRawAudioSamples: true },
      hooks: {
        onStatus: (status) => {
          if (status === "live") {
            reachedLive = true;
            speaker.textContent = `Go ahead, ${agentName} is listening.`;
          }
          setState(status);
        },
        onAgentStartTalking: () => {
          speaker.textContent = `${agentName} is speaking…`;
        },
        onAgentStopTalking: () => {
          speaker.textContent = "Your turn.";
        },
        onAudio: showLevel,
        onError: (error) => showError(errorMessage(error)),
        onEnd: () => {
          bars.forEach((bar) => (bar.style.height = "4px"));
          if (reachedLive) {
            setState("ended");
            if (!leadUrl) {
              speaker.textContent = "Call ended. Refreshing to show any lookups…";
              setTimeout(() => window.location.reload(), 2500);
              return;
            }
            speaker.textContent = `Thanks. ${agentName}'s call is being analyzed.`;
            note.hidden = false;
            waitForStatusChange(leadUrl, waitStatus, note);
            return;
          }
          // Never connected. If the call was created, tell our backend so
          // the lead does not wait for a webhook about a call nobody joined.
          setState("failed");
          speaker.textContent = "The call didn't connect. This page will refresh.";
          const callId = call?.callId;
          if (!callId || !leadUrl) {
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
  };

  button.addEventListener("click", () => {
    if (button.dataset.mode === "hangup") {
      call?.end();
    } else {
      start();
    }
  });

  window.addEventListener("beforeunload", () => {
    call?.end();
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

// Polls the lead until its status differs from `status`, then reloads.
function waitForStatusChange(leadUrl, status, note, { webhookHint = true } = {}) {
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
    if (note && webhookHint && Date.now() - startedAt > WEBHOOK_HINT_MS) {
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
