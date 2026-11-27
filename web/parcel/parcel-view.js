const find = (id) => document.getElementById(id);
const button = find("approve");
const choices = [...document.querySelectorAll("input[name=mode]")];
const validId = (value) =>
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
let following = false;
let examples = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, options) {
  const response = await fetch(path, { cache: "no-store", ...options });
  const body = await response.json();
  if (!response.ok)
    throw new Error(body.error || "Could not read the dispatch ledger.");
  return body;
}
function busy(value) {
  following = value;
  button.disabled = value;
  choices.forEach((choice) => {
    choice.disabled = value;
  });
}
function show(run) {
  find("approved").textContent = "1";
  find("attempts").textContent = run.attempts;
  find("parcels").textContent = run.parcels;
  const entries = run.receipts.map((r) => {
    const item = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = "Attempt " + r.attempt + " · ";
    const effect = r.committed ? "Parcel recorded" : "Earlier dispatch reused";
    item.append(title, effect + " · HTTP " + r.response);
    return item;
  });
  if (!entries.length) {
    const item = document.createElement("li");
    item.textContent = "Approval received. Waiting for the receiver.";
    entries.push(item);
  }
  find("attempt-log").replaceChildren(...entries);
  const complete = run.status === "complete";
  find("status").textContent = complete
    ? "Workflow complete"
    : "Workflow " + run.status;
  find("outcome").textContent = complete
    ? run.parcels === 1
      ? "One approval produced one dispatch."
      : "One approval produced " + run.parcels + " dispatches."
    : "";
  choices.forEach((choice) => {
    choice.checked = choice.value === run.mode;
  });
}
async function follow(id) {
  const share = new URL(location.href);
  share.hash = id;
  find("share").href = share.href;
  find("share").hidden = false;
  for (let attempt = 0; attempt < 65; attempt++) {
    const state = await request("/api/parcels/" + id);
    show(state);
    if (["complete", "errored", "terminated"].includes(state.status)) return;
    await delay(1100);
  }
  throw new Error(
    "The workflow is still running. Reopen the receipt link to check again.",
  );
}
function report(error) {
  find("status").textContent = "Could not finish";
  find("outcome").textContent = error.message;
}
function showExample() {
  if (following || location.hash) return;
  const mode = choices.find(choice => choice.checked).value;
  const sample = examples.find(run => run.mode === mode);
  if (!sample) return;
  show(sample);
  find("status").textContent = "Recorded on Cloudflare";
  find("share").hidden = true;
}
choices.forEach(choice => choice.addEventListener("change", () => {
  if (following) return;
  history.replaceState(null, "", location.pathname + location.search);
  showExample();
}));
request("/cloudflare-parcel-runs.json").then(data => {
  examples = data.runs;
  showExample();
}).catch(() => { /* Live approvals also work without a saved example. */ });
button.addEventListener("click", async () => {
  if (following) return;
  busy(true);
  find("status").textContent = "Submitting approval";
  find("share").hidden = true;
  for (const name of ["approved", "attempts", "parcels"]) find(name).textContent = "—";
  find("attempt-log").replaceChildren();
  find("outcome").textContent = "";
  try {
    const mode = choices.find((choice) => choice.checked).value;
    const { id } = await request("/api/parcels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    history.replaceState(null, "", "#" + id);
    await follow(id);
  } catch (error) {
    report(error);
  } finally {
    busy(false);
  }
});
const existing = location.hash.slice(1);
if (validId(existing)) {
  busy(true);
  follow(existing)
    .catch(report)
    .finally(() => busy(false));
}
