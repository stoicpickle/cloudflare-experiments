# One approval. Two attempts. How many parcels?

You approve one fictional parcel. A Cloudflare Workflow sends the order to a receiver, which records the dispatch and then deliberately returns HTTP 503. The Workflow retries. What ends up in the dispatch ledger depends on how the receiver handles that second attempt.

| What the deployed Workflow recorded | Dispatch again | Reuse the approval key |
| --- | ---: | ---: |
| Approvals | 1 | 1 |
| Delivery attempts | 2 | 2 |
| Parcels recorded | **2** | **1** |

**[Try the parcel experiment](https://presence-lab.russwonsley.workers.dev/parcel/)** · [Watch the 40-second demo](https://presence-lab.russwonsley.workers.dev/demo.webm) · [Inspect both receipts](web/public/cloudflare-parcel-runs.json)

Before enabling retries on a warehouse integration, run the [order retry checklist](web/public/order-retry-check.txt) in staging. It checks that a failed confirmation leaves one packing job and a separate order still goes through. Before shipping a multiplayer lobby change, use the [lobby join checklist](web/public/lobby-join-check.txt) to check what a newcomer sees while a teammate stays idle.

Both runs completed. In the keyed run, the Workflow sent the same `Idempotency-Key` on each attempt. A unique column in the receiver’s SQLite table let `INSERT OR IGNORE` skip the duplicate. [Workflow retry](https://github.com/stoicpickle/cloudflare-experiments/blob/33ebca4c9ad6ad6ad36f082747ac568818be84e7/src/parcel.js#L87-L95) · [Receiver write](https://github.com/stoicpickle/cloudflare-experiments/blob/33ebca4c9ad6ad6ad36f082747ac568818be84e7/src/parcel.js#L53-L60)

## Run locally

Use Node 24, npm and tar. Install with `npm ci`.

- `npm run dev` builds the browser client and starts a local Worker. Open the URL Wrangler prints. Production credentials are unnecessary.
- `npm run measure` builds the client, starts a temporary local Worker, measures three pairs of presence runs and shuts it down. Use `npm run measure -- --window 40000 --repeats 3` for a 40-second idle interval. Supply `--out results.json` to save fresh results.
- `npm run smoke -- http://localhost:8787` verifies both UI routes, then runs both real parcel modes through your running Worker. Each run creates one synthetic approval.
- `npm run deploy` deploys the Worker, SQLite Durable Objects and Workflow described in `wrangler.jsonc` to your selected Cloudflare account. For a separate installation, choose unused Worker and Workflow names first.

## Presence experiment

Can a late arrival see someone already standing still in a Yjs room? In three local Chrome trials and three against the deployed Worker, Bob could already see Alice when his document synced. When Alice announced herself *after* Bob joined, he saw her 5–20 ms after sync locally and 50–65 ms after sync on Cloudflare. We observed each room for 40 seconds and confirmed a fresh update arrived afterward. The missing-player report did not reproduce on this Chrome installation and network path on November 26, 2026. [Try the presence experiment](https://presence-lab.russwonsley.workers.dev/) · [Inspect the six deployed traces](web/public/cloudflare-runs.json)

Alice always joins first and creates the shared note. In one trial she announces her name and waits for the server's echo before Bob joins. In the control she announces it after Bob synchronizes. Each participant has its own Y.Doc and WebSocket. Cross-tab broadcast is disabled. The observer counts named participants and records milliseconds from Bob's first document-sync event until he sees Alice. Zero means she was already visible by the time of sync. The recording freezes the views at the end of the idle interval, then Alice changes her activity on the same connection as a positive control. The result includes both observations.

The local viewer reads measured Chromium runs from `web/public/baseline.json`. The hosted viewer reads the Cloudflare series from `web/public/cloudflare-runs.json`. Live tests use a five-second window. A shared trace is embedded in the URL fragment and reopens as a recording. The experiment uses fictional participant names and notes. To create a fresh set of six browser baselines, build the project, start Wrangler, then run `node test/engine.browser-baseline.mjs http://localhost:8787 40000` with Google Chrome installed. That command replaces the local baseline. An HTTPS deployment URL records to the separate Cloudflare file.

A developer originally reported a missing roster on the late-join path. This project credits that report and measures what happens in its own environment. `y-partyserver@2.2.0` and `partyserver@0.5.10` were the published versions when tested. The non-test source files in both packages matched upstream commit `f0a2e97d233f24545b2648aec2ed6a191e11074e` at the time of comparison. The deployed bundle uses the pinned npm packages. [Original issue and reporter](https://github.com/cloudflare/partykit/issues/420) · [Upstream test](https://github.com/cloudflare/partykit/blob/f0a2e97d233f24545b2648aec2ed6a191e11074e/packages/y-partyserver/src/tests/integration.test.ts#L239)

## Parcel experiment

One approval starts a real Cloudflare Workflow. An isolated receiver records a fictional parcel in a SQLite Durable Object and deliberately returns HTTP 503 on the first attempt. The Workflow throws on this response, and the platform retries the step after its configured delay. In plain mode the second request creates another parcel. In keyed mode the Workflow sends the same approval key on both attempts and a unique database constraint makes the receiver reuse the original dispatch. The displayed Workflow status comes from the Workflows API. The parcel total and attempt history come from the receiver's independent ledger.

Receipt links expire after one hour. The public endpoint caps starts at 120 per UTC day. No real inventory, addresses, email or payments are involved. The source download contains this project and its lockfile. [Cloudflare Workflow retries](https://developers.cloudflare.com/workflows/build/sleeping-and-retrying/)

## Licenses

The experiment code is available under the [MIT license](LICENSE). The pages serve Barlow Condensed, DM Sans and IBM Plex Mono locally under the [SIL Open Font License](web/public/font-licenses.txt).
