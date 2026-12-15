/* Derived board state: whether a ticket's conversation still exists, and what
   the destructive-action guard may conclude from a fresh look at it.

   These run against `src/live.js` directly rather than the bundle, because the
   interesting behaviour is the cache policy — a deleted conversation must stop
   being reported as a running worker, and it must not be resurrected from
   cached metadata. Driving that through the 5s board poll would mean waiting
   out real TTLs to prove a cache decision.

   Run: node --test test/live.test.mjs
*/

import assert from "node:assert/strict";
import { test } from "node:test";

import { Live, conversationSpend } from "../src/live.js";

/* Let every background refresh started by the last decorate() settle. */
async function settle() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function notFound() {
  const err = new Error("404 not found");
  err.status = 404;
  return err;
}

/* A host whose conversation endpoint can be switched from "here" to "deleted"
   mid-test, which is what happens when the user deletes a conversation from
   the Canvas sidebar while the board is open. */
function conversationHost({ status = "running", summary = "Editing the beat counter" } = {}) {
  const host = {
    gone: false,
    requests: [],
    agentServer: {
      async request({ path }) {
        host.requests.push(path);
        if (host.gone) throw notFound();
        if (path.includes("/events/search")) {
          return {
            items: [{
              tool_call: { name: "terminal", arguments: JSON.stringify({ summary }) },
              timestamp: "2026-08-29T19:37:00Z",
            }],
          };
        }
        return {
          execution_status: status,
          agent: { llm: { model: "anthropic/claude-fable-5" } },
          stats: { usage_to_metrics: { default: { accumulated_cost: 1.5 } } },
        };
      },
    },
  };
  return host;
}

/* The caches are real TTL caches; a test that wants the next read to refetch
   says so instead of sleeping for ten seconds. */
function expireCaches(live) {
  for (const cache of [live.models, live.statuses, live.summaries, live.spends, live.missing]) {
    cache.ttlMs = 0;
  }
}

function ticket(extra = {}) {
  return {
    id: "t1",
    status: "in_progress",
    conversation_id: "c1",
    entries: [{ id: "e1", author: "user", body: "beat counter", created_at: 1 }],
    ...extra,
  };
}

test("a live conversation decorates the ticket as a running worker", async () => {
  const live = new Live(conversationHost());
  expireCaches(live);

  live.decorate([ticket()], "");
  await settle();
  const [decorated] = live.decorate([ticket()], "");

  assert.equal(decorated.conversation_missing, false);
  assert.equal(decorated.conversation_status, "running");
  assert.equal(decorated.latest_action.summary, "Editing the beat counter");
  assert.equal(decorated.llm_model, "anthropic/claude-fable-5");
  assert.equal(decorated.spend_usd, 1.5);
});

test("a deleted conversation is not resurrected from cached metadata", async () => {
  const host = conversationHost();
  const live = new Live(host);
  expireCaches(live);

  // The board saw this worker running.
  live.decorate([ticket()], "");
  await settle();
  const [before] = live.decorate([ticket()], "");
  assert.equal(before.conversation_status, "running");

  // The user deletes the conversation from Canvas.
  host.gone = true;
  // Nothing issued while it still existed may land after the flip.
  await settle();

  live.decorate([ticket()], "");
  await settle();
  const [after] = live.decorate([ticket()], "");

  assert.equal(after.conversation_missing, true, "the card says the conversation is gone");
  assert.equal(
    after.conversation_status,
    null,
    "a worker that no longer exists cannot still be reported as running",
  );
  assert.equal(after.latest_action, null, "its last action is history, not telemetry");
  assert.equal(after.llm_model, null);
  assert.equal(after.spend_usd, null);
});

test("a ticket with no conversation is never reported missing", () => {
  const live = new Live(conversationHost());
  const [decorated] = live.decorate([ticket({ conversation_id: null, status: "pending" })], "");
  assert.equal(decorated.conversation_missing, false);
  assert.equal(decorated.conversation_url, null);
});

/* ------------------------------------------------------------ probeConversation

   The destructive-action guard needs a fresh answer, not a cached one: it is
   about to forget a worker, so "it looked idle a minute ago" is not enough. */

test("probing a running conversation reports its status", async () => {
  const live = new Live(conversationHost({ status: "running" }));
  assert.deepEqual(
    await live.probeConversation("c1"),
    { status: "running", missing: false, error: null },
  );
});

test("probing a deleted conversation reports it as missing, not as an error", async () => {
  const host = conversationHost();
  host.gone = true;
  const live = new Live(host);
  assert.deepEqual(
    await live.probeConversation("c1"),
    { status: null, missing: true, error: null },
  );
});

test("probing a conversation that cannot be read reports the failure", async () => {
  const live = new Live({
    agentServer: {
      async request() {
        const err = new Error("502 Bad Gateway");
        err.status = 502;
        throw err;
      },
    },
  });
  const probe = await live.probeConversation("c1");
  assert.equal(probe.missing, false);
  assert.equal(probe.status, null);
  assert.equal(probe.error, "502 Bad Gateway", "the guard must know it could not prove anything");
});

test("probing ignores whatever the caches hold", async () => {
  const host = conversationHost({ status: "running" });
  const live = new Live(host);

  // Warm the caches with a running status...
  live.decorate([ticket()], "");
  await settle();
  assert.equal(live.conversationStatus("c1"), "running");

  // ...then the conversation is gone. The cached status must not answer for it.
  host.gone = true;
  const probe = await live.probeConversation("c1");
  assert.equal(probe.missing, true);
  assert.equal(probe.status, null);
});

test("spend is the sum across every LLM a conversation used", () => {
  assert.equal(
    conversationSpend({
      stats: { usage_to_metrics: { default: { accumulated_cost: 4 }, condenser: { accumulated_cost: 0.25 } } },
    }),
    4.25,
  );
  assert.equal(conversationSpend({}), 0);
});
