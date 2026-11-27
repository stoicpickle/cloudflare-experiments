const find = (id) => document.getElementById(id);
const button = find("approve");
const choices = [...document.querySelectorAll("input[name=mode]")];
const validId = (value) =>
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let following = false;
let examples = [];
let examplesLoaded = false;
let lastRun = null;
let displayedCount = null;

async function request(path, options) {
  const response = await fetch(path, { cache: "no-store", ...options });
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error("The dispatch ledger returned an unreadable response. Try a new approval.");
  }
  if (!response.ok)
    throw new Error(body.error || "Could not read the dispatch ledger.");
  return body;
}

function busy(value) {
  following = value;
  button.disabled = value;
  choices.forEach((choice) => { choice.disabled = value; });
  find("result-heading").setAttribute("aria-busy", String(value));
}

function showParcels(count, emptyMessage = "No parcels have been recorded yet.") {
  const known = Number.isInteger(count) && count >= 0;
  find("parcels").textContent = known ? String(count) : "—";
  find("parcel-label").textContent = count === 1 ? "parcel recorded" : "parcels recorded";
  const figure = document.querySelector(".parcel-display");
  figure.setAttribute("aria-label", known
    ? `${count} ${count === 1 ? "parcel" : "parcels"} recorded${count > 4 ? "; first four shown" : ""}`
    : "Parcel count is not available yet");
  find("parcel-empty").textContent = emptyMessage;
  if (displayedCount === count) return;
  displayedCount = count;
  const images = Array.from({ length: known ? Math.min(count, 4) : 0 }, () => {
    const image = document.createElement("img");
    image.src = "/parcel-box.webp";
    image.alt = "";
    image.width = 720;
    image.height = 537;
    image.decoding = "async";
    return image;
  });
  find("parcel-objects").replaceChildren(...images);
}

function resetReceipt(source, message) {
  lastRun = null;
  find("run-source").textContent = source;
  find("approved").textContent = "—";
  find("attempts").textContent = "—";
  find("share").hidden = true;
  showParcels(null, message);
  const item = document.createElement("li");
  item.className = "log-empty";
  item.textContent = message;
  find("attempt-log").replaceChildren(item);
}

function show(run, source = "live") {
  lastRun = run;
  find("approved").textContent = "1";
  find("attempts").textContent = String(run.attempts);
  showParcels(run.parcels);
  const entries = run.receipts.map((receipt) => {
    const item = document.createElement("li");
    const top = document.createElement("div");
    top.className = "event-top";
    const attempt = document.createElement("span");
    attempt.textContent = "Attempt " + receipt.attempt;
    const response = document.createElement("span");
    response.textContent = "HTTP " + receipt.response;
    top.append(attempt, response);
    const title = document.createElement("strong");
    title.className = "event-title";
    title.textContent = receipt.committed ? "Parcel recorded" : "Earlier dispatch reused";
    const detail = document.createElement("span");
    detail.className = "event-detail";
    detail.textContent = receipt.response >= 400
      ? "The dispatch was saved, but its acknowledgement failed."
      : receipt.committed
        ? "The retry created another dispatch."
        : "The approval key prevented a second parcel.";
    item.append(top, title, detail);
    return item;
  });
  if (!entries.length) {
    const item = document.createElement("li");
    item.className = "log-empty";
    item.textContent = "Approval received. Waiting for the receiver.";
    entries.push(item);
  }
  find("attempt-log").replaceChildren(...entries);
  const complete = run.status === "complete";
  const failed = ["errored", "terminated"].includes(run.status);
  find("run-source").textContent = source === "recorded"
    ? "Recorded Cloudflare run"
    : "Live run";
  find("status").textContent = source === "recorded"
    ? "Recorded on Cloudflare"
    : complete ? "Workflow complete" : "Workflow " + run.status;
  find("outcome").textContent = complete
    ? run.parcels === 1
      ? "The packing list has one job. The warehouse recognized the retry and reused the dispatch it had already saved."
      : `The packing list has ${run.parcels} jobs for one approval. Someone would need to catch the duplicate before both parcels shipped.`
    : failed
      ? `The workflow ${run.status}. This receipt shows the parcels recorded before it stopped.`
      : "The live workflow is running. Parcels appear only when the receiver records them.";
  find("receipt-note").textContent = source === "recorded"
    ? "A saved result from a real Cloudflare run. Approve one parcel to create a new live receipt."
    : failed
      ? "The workflow stopped. You can approve a new run or revisit this receipt."
      : "Each event reflects a receiver response, including the failed acknowledgement.";
  choices.forEach((choice) => { choice.checked = choice.value === run.mode; });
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
  throw new Error("The workflow is still running. Reopen the receipt link to check again.");
}

function report(error) {
  find("status").textContent = "Could not finish";
  find("run-source").textContent = "Live receipt unavailable";
  find("outcome").textContent = error.message || "Could not read the receipt. Try a new approval.";
  find("receipt-note").textContent = lastRun
    ? "The parcel count and events above are the last observed receiver state. Reopen this receipt to check again."
    : "No receiver result has been verified. Approve a new parcel to try again.";
  if (!lastRun) {
    showParcels(null, "No receiver result could be verified.");
    const item = document.createElement("li");
    item.className = "log-empty";
    item.textContent = "The dispatch receipt could not be loaded.";
    find("attempt-log").replaceChildren(item);
  }
}

function showExample() {
  if (following || validId(location.hash.slice(1))) return;
  const mode = choices.find((choice) => choice.checked).value;
  const sample = examples.find((run) => run.mode === mode);
  if (sample) {
    show(sample, "recorded");
    find("share").hidden = true;
    return;
  }
  resetReceipt(examplesLoaded ? "Ready for a live approval" : "Loading a recorded Cloudflare run",
    examplesLoaded ? "Approve one parcel to open a live receipt." : "Reading the dispatch receipt…");
  find("status").textContent = examplesLoaded ? "Ready to run" : "Reading recorded run";
  find("outcome").textContent = examplesLoaded
    ? "A recorded example is unavailable. Choose how to handle retries, then approve a live run."
    : "The recorded result will appear here. You can also approve a new live run.";
}

choices.forEach((choice) => choice.addEventListener("change", () => {
  if (following) return;
  history.replaceState(null, "", location.pathname + location.search);
  showExample();
}));

request("/cloudflare-parcel-runs.json").then((data) => {
  examples = Array.isArray(data.runs) ? data.runs : [];
  examplesLoaded = true;
  showExample();
}).catch(() => {
  examplesLoaded = true;
  showExample();
});

button.addEventListener("click", async () => {
  if (following) return;
  const mode = choices.find((choice) => choice.checked).value;
  busy(true);
  history.replaceState(null, "", location.pathname + location.search);
  resetReceipt("Live run", "Waiting for the receiver to record a parcel.");
  find("status").textContent = "Submitting approval";
  find("outcome").textContent = "Submitting one approval. The receipt will show what the receiver actually records.";
  find("receipt-note").textContent = "Each event reflects a receiver response, including the failed acknowledgement.";
  try {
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
  resetReceipt("Loading a live receipt", "Reading this dispatch receipt…");
  find("status").textContent = "Reading live receipt";
  follow(existing).catch(report).finally(() => busy(false));
}
