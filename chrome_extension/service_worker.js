const ALLOWED_DOMAINS = ["mvnigma.com.br", "estudativa.com.br", "pt.duolingo.com"];
const ALARM_NAME = "study-monitor-sample";
const SAMPLE_PERIOD_SECONDS = 30;
const IDLE_THRESHOLD_SECONDS = 600;
const MAX_EVENT_SECONDS = 30;
const MAX_QUEUE_SIZE = 10000;
let cycleInProgress = Promise.resolve();

function domainForUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    return ALLOWED_DOMAINS.find((domain) => host === domain || host.endsWith(`.${domain}`)) || null;
  } catch {
    return null;
  }
}

async function getCurrentSnapshot() {
  let domain = null;
  try {
    const window = await chrome.windows.getLastFocused();
    if (window.focused && window.id !== chrome.windows.WINDOW_ID_NONE) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: window.id });
      if (tab?.url) domain = domainForUrl(tab.url);
    }
  } catch {
    // Restricted browser pages and a closed browser window are treated as untracked.
  }
  let idleState = "idle";
  try {
    idleState = await chrome.idle.queryState(IDLE_THRESHOLD_SECONDS);
  } catch {
    idleState = "idle";
  }
  return {
    domain,
    state: domain ? (idleState === "active" ? "active" : "idle") : "no_site",
    updated_at: new Date().toISOString()
  };
}

async function updateBadge(snapshot) {
  const text = snapshot.state === "active" ? "ON" : snapshot.state === "idle" ? "Zz" : "";
  const color = snapshot.state === "active" ? "#16803c" : "#7b8490";
  await chrome.action.setBadgeText({ text });
  if (text) await chrome.action.setBadgeBackgroundColor({ color });
}

async function queueEvent(event) {
  const stored = await chrome.storage.local.get({ eventQueue: [] });
  const queue = stored.eventQueue;
  queue.push(event);
  if (queue.length > MAX_QUEUE_SIZE) queue.splice(0, queue.length - MAX_QUEUE_SIZE);
  await chrome.storage.local.set({ eventQueue: queue });
}

async function flushQueue(config) {
  if (!config?.serverUrl || !config?.token || !config?.deviceId) return;
  const stored = await chrome.storage.local.get({ eventQueue: [] });
  const queue = stored.eventQueue;
  if (!queue.length) return;
  const batch = queue.slice(0, 100);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${config.serverUrl}/api/v1/pulses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${config.token}`
      },
      body: JSON.stringify({ events: batch }),
      signal: controller.signal
    });
    if (!response.ok) return;
    const latest = await chrome.storage.local.get({ eventQueue: [] });
    const ids = new Set(batch.map((event) => event.event_id));
    await chrome.storage.local.set({
      eventQueue: latest.eventQueue.filter((event) => !ids.has(event.event_id)),
      lastSyncAt: new Date().toISOString()
    });
  } catch {
    // Keep the durable queue and retry on the next alarm or browser event.
  } finally {
    clearTimeout(timeout);
  }
}

async function runCycle() {
  const configState = await chrome.storage.local.get({ config: null, lastSample: null, eventQueue: [] });
  const nowMs = Date.now();
  const snapshot = await getCurrentSnapshot();
  const previous = configState.lastSample;

  if (previous && Number.isFinite(previous.at) && previous.snapshot?.domain &&
      (previous.snapshot.state === "active" || previous.snapshot.state === "idle")) {
    const elapsed = Math.floor((nowMs - previous.at) / 1000);
    const seconds = Math.min(Math.max(elapsed, 0), MAX_EVENT_SECONDS);
    if (seconds > 0 && configState.config?.deviceId) {
      const active = previous.snapshot.state === "active";
      await queueEvent({
        event_id: crypto.randomUUID(),
        device_id: configState.config.deviceId,
        observed_at: new Date(previous.at).toISOString(),
        domain: previous.snapshot.domain,
        gross_seconds: seconds,
        net_seconds: active ? seconds : 0,
        state: active ? "active" : "idle"
      });
    }
  }

  await chrome.storage.local.set({ lastSample: { at: nowMs, snapshot } });
  await chrome.storage.local.set({ currentSnapshot: snapshot });
  await updateBadge(snapshot);
  await flushQueue(configState.config);
}

function scheduleCycle() {
  cycleInProgress = cycleInProgress.then(runCycle, runCycle).catch(() => {});
  return cycleInProgress;
}

async function initializeMonitor() {
  await chrome.idle.setDetectionInterval(IDLE_THRESHOLD_SECONDS);
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  await scheduleCycle();
}

chrome.runtime.onInstalled.addListener(() => { void initializeMonitor(); });
chrome.runtime.onStartup.addListener(() => { void initializeMonitor(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) void scheduleCycle();
});
chrome.tabs.onActivated.addListener(() => { void scheduleCycle(); });
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "complete") void scheduleCycle();
});
chrome.windows.onFocusChanged.addListener(() => { void scheduleCycle(); });
chrome.idle.onStateChanged.addListener(() => { void scheduleCycle(); });

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "configuration-updated") {
    void scheduleCycle();
    return false;
  }
  if (message?.type === "get-status") {
    void chrome.storage.local.get({ config: null, currentSnapshot: null, eventQueue: [], lastSyncAt: null })
      .then((data) => sendResponse({
        configured: Boolean(data.config?.serverUrl && data.config?.token),
        snapshot: data.currentSnapshot,
        queued: data.eventQueue.length,
        lastSyncAt: data.lastSyncAt
      }))
      .catch(() => sendResponse({ configured: false, queued: 0 }));
    return true;
  }
  return false;
});

void initializeMonitor();
