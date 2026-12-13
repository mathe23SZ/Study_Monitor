const dashboard = document.querySelector("#dashboard");
const loginShell = document.querySelector("#login-shell");
const loginForm = document.querySelector("#login-form");
const loginError = document.querySelector("#login-error");
const updatedAt = document.querySelector("#updated-at");
const credentialKey = "study-monitor-dashboard-auth";
const refreshPeriodMs = 30_000;
let activeRange = "day";
let currentGoalMinutes = 60;
let refreshInProgress = false;

function showLogin() {
  dashboard.hidden = true;
  loginShell.hidden = false;
  document.querySelector("#username").focus();
}

function showDashboard() {
  loginShell.hidden = true;
  dashboard.hidden = false;
}

function basicHeader(username, password) {
  return `Basic ${btoa(`${username}:${password}`)}`;
}

function formatDuration(seconds) {
  const safeSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  if (safeSeconds > 0 && safeSeconds < 60) return "<1 min";
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${minutes} min`;
}

function formatDate(dateString) {
  return new Date(`${dateString}T12:00:00`).toLocaleDateString("pt-BR");
}

async function requestDashboard(authHeader, range = activeRange) {
  const response = await fetch(`/api/v1/dashboard?range=${encodeURIComponent(range)}`, {
    headers: { Authorization: authHeader },
    cache: "no-store"
  });
  if (response.status === 401) return { authenticated: false };
  if (!response.ok) throw new Error(`Server error ${response.status}`);
  return { authenticated: true, data: await response.json() };
}

function setRangeControl(range) {
  activeRange = range;
  document.querySelectorAll(".range-button").forEach((button) => {
    const selected = button.dataset.range === range;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}

function renderDaily(data) {
  document.querySelector("#study-period-label").textContent = "HOJE";
  document.querySelector("#study-caption").textContent = "Tempo líquido acumulado no dia.";
  document.querySelector("#study-note").textContent = "Hoje";
  document.querySelector("#net-time").textContent = formatDuration(data.net_seconds);
  document.querySelector("#weekly-bars").hidden = true;

  document.querySelector("#goal-period-label").textContent = "PROGRESSO DE HOJE";
  document.querySelector("#goal-progress").textContent = formatDuration(data.net_seconds);
  document.querySelector("#goal-of").innerHTML = `de <strong>${formatDuration(data.daily_goal_seconds)}</strong>`;
  document.querySelector("#goal-caption").textContent = `Meta diária: ${data.daily_goal_minutes} minutos.`;
  document.querySelector("#goal-week-days").hidden = true;
  const reached = data.net_seconds >= data.daily_goal_seconds;
  document.querySelector("#goal-note").textContent = reached
    ? "Meta alcançada"
    : `Faltam ${formatDuration(data.remaining_seconds)}`;
  updateProgress(data.progress_percent, "Progresso da meta diária");
}

function renderWeekly(data) {
  const periodStart = formatDate(data.period_start);
  const periodEnd = formatDate(data.period_end);
  document.querySelector("#study-period-label").textContent = "SEMANA ATUAL";
  document.querySelector("#study-caption").textContent = `${periodStart} a ${periodEnd} · segunda a domingo.`;
  document.querySelector("#study-note").textContent = "Total da semana";
  document.querySelector("#net-time").textContent = formatDuration(data.net_seconds);
  renderWeekBars(data.days, data.daily_goal_seconds);

  document.querySelector("#goal-period-label").textContent = "RESULTADO DA SEMANA";
  document.querySelector("#goal-progress").textContent = `${data.days_goal_met}/${data.days_in_period}`;
  document.querySelector("#goal-of").textContent = "dias na meta";
  document.querySelector("#goal-caption").textContent = `Meta diária de ${data.daily_goal_minutes} minutos por dia.`;
  document.querySelector("#goal-note").textContent = `${data.days_goal_met} ${data.days_goal_met === 1 ? "dia atingido" : "dias atingidos"}`;
  renderWeekGoalDays(data.days);
  updateProgress(data.days_goal_percent, "Dias da semana que atingiram a meta diária");
}

function updateProgress(percent, label) {
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  const track = document.querySelector("#goal-progress-track");
  track.setAttribute("aria-label", label);
  track.setAttribute("aria-valuenow", String(value));
  track.querySelector(".progress-fill").style.width = `${value}%`;
}

function dayLabel(dateString) {
  return new Intl.DateTimeFormat("pt-BR", { weekday: "short", timeZone: "UTC" })
    .format(new Date(`${dateString}T12:00:00Z`))
    .replace("-feira", "")
    .replace(".", "");
}

function renderWeekBars(days, dailyGoalSeconds) {
  const container = document.querySelector("#weekly-bars");
  container.replaceChildren();
  const scale = Math.max(dailyGoalSeconds, ...days.map((day) => day.net_seconds), 1);
  for (const day of days) {
    const column = document.createElement("div");
    column.className = "weekly-bar-column";
    const track = document.createElement("div");
    track.className = "weekly-bar-track";
    const fill = document.createElement("span");
    fill.className = "weekly-bar-fill";
    fill.style.height = `${Math.max(day.net_seconds > 0 ? 5 : 0, Math.min(day.net_seconds / scale * 100, 100))}%`;
    track.append(fill);
    const dayText = document.createElement("span");
    dayText.className = "weekly-bar-label";
    dayText.textContent = dayLabel(day.date);
    column.title = `${formatDate(day.date)}: ${formatDuration(day.net_seconds)}`;
    column.setAttribute("aria-label", column.title);
    column.append(track, dayText);
    container.append(column);
  }
  container.hidden = false;
}

function renderWeekGoalDays(days) {
  const container = document.querySelector("#goal-week-days");
  container.replaceChildren();
  for (const day of days) {
    const item = document.createElement("span");
    item.className = `goal-day${day.goal_met ? " is-met" : ""}`;
    item.textContent = dayLabel(day.date);
    item.title = `${formatDate(day.date)}${day.goal_met ? ": meta atingida" : ": meta não atingida"}`;
    item.setAttribute("aria-label", item.title);
    container.append(item);
  }
  container.hidden = false;
}

function render(data) {
  currentGoalMinutes = data.daily_goal_minutes;
  setRangeControl(data.range);
  if (data.range === "week") renderWeekly(data);
  else renderDaily(data);
  document.querySelector("#connection-label").textContent = "Conectado ao servidor";
  document.querySelector(".connection").classList.remove("is-offline");
  updatedAt.textContent = `Atualizado às ${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
}

async function loadRange(range = activeRange) {
  const authHeader = sessionStorage.getItem(credentialKey);
  if (!authHeader) return false;
  const result = await requestDashboard(authHeader, range);
  if (!result.authenticated) {
    sessionStorage.removeItem(credentialKey);
    showLogin();
    return false;
  }
  render(result.data);
  showDashboard();
  return true;
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const username = document.querySelector("#username").value.trim();
  const passwordInput = document.querySelector("#password");
  try {
    const authHeader = basicHeader(username, passwordInput.value);
    const result = await requestDashboard(authHeader, activeRange);
    if (!result.authenticated) {
      loginError.hidden = false;
      return;
    }
    sessionStorage.setItem(credentialKey, authHeader);
    passwordInput.value = "";
    render(result.data);
    showDashboard();
  } catch {
    loginError.hidden = false;
  }
});

document.querySelectorAll(".range-button").forEach((button) => {
  button.addEventListener("click", async () => {
    const nextRange = button.dataset.range;
    setRangeControl(nextRange);
    try {
      await loadRange(nextRange);
    } catch {
      document.querySelector("#connection-label").textContent = "Servidor indisponível";
      document.querySelector(".connection").classList.add("is-offline");
      updatedAt.textContent = "Não foi possível atualizar. Tente novamente.";
    }
  });
});

document.querySelector("#refresh").addEventListener("click", async () => {
  if (refreshInProgress) return;
  refreshInProgress = true;
  const button = document.querySelector("#refresh");
  button.disabled = true;
  try {
    await loadRange(activeRange);
  } catch {
    document.querySelector("#connection-label").textContent = "Servidor indisponível";
    document.querySelector(".connection").classList.add("is-offline");
    updatedAt.textContent = "Não foi possível atualizar. Tente novamente.";
  } finally {
    button.disabled = false;
    refreshInProgress = false;
  }
});

const goalDialog = document.querySelector("#goal-dialog");
document.querySelector("#edit-goal").addEventListener("click", () => {
  document.querySelector("#goal-minutes").value = String(currentGoalMinutes);
  document.querySelector("#goal-error").hidden = true;
  goalDialog.showModal();
});
document.querySelector("#close-goal-dialog").addEventListener("click", () => goalDialog.close());
document.querySelector("#cancel-goal-dialog").addEventListener("click", () => goalDialog.close());

document.querySelector("#goal-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = document.querySelector("#goal-error");
  const saveButton = document.querySelector("#save-goal");
  const minutes = Number(document.querySelector("#goal-minutes").value);
  error.hidden = true;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    error.textContent = "Informe um valor inteiro de 1 a 1.440 minutos.";
    error.hidden = false;
    return;
  }
  saveButton.disabled = true;
  try {
    const response = await fetch("/api/v1/settings/daily-goal", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: sessionStorage.getItem(credentialKey) || ""
      },
      body: JSON.stringify({ daily_goal_minutes: minutes })
    });
    if (response.status === 401) {
      sessionStorage.removeItem(credentialKey);
      goalDialog.close();
      showLogin();
      return;
    }
    if (!response.ok) throw new Error("Could not save goal.");
    await response.json();
    currentGoalMinutes = minutes;
    goalDialog.close();
    await loadRange(activeRange);
  } catch {
    error.textContent = "Não foi possível salvar. Verifique a conexão e tente novamente.";
    error.hidden = false;
  } finally {
    saveButton.disabled = false;
  }
});

async function start() {
  const authHeader = sessionStorage.getItem(credentialKey);
  if (authHeader) {
    try {
      if (await loadRange(activeRange)) return;
    } catch {
      loginError.hidden = false;
    }
  }
  showLogin();
}

void start();
window.setInterval(async () => {
  if (dashboard.hidden || refreshInProgress) return;
  refreshInProgress = true;
  try {
    await loadRange(activeRange);
  } catch {
    document.querySelector("#connection-label").textContent = "Servidor indisponível";
    document.querySelector(".connection").classList.add("is-offline");
  } finally {
    refreshInProgress = false;
  }
}, refreshPeriodMs);
