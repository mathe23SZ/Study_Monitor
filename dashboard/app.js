const dashboard = document.querySelector("#dashboard");
const loginShell = document.querySelector("#login-shell");
const loginForm = document.querySelector("#login-form");
const loginError = document.querySelector("#login-error");
const updatedAt = document.querySelector("#updated-at");
const credentialKey = "study-monitor-dashboard-auth";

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

async function readDashboard(authHeader) {
  const response = await fetch("/api/v1/dashboard", {
    headers: { Authorization: authHeader },
    cache: "no-store"
  });
  if (response.status === 401) return { authenticated: false };
  if (!response.ok) throw new Error(`Server error ${response.status}`);
  return { authenticated: true, data: await response.json() };
}

function render(data) {
  // Values remain intentionally empty until the next stage defines their calculations.
  document.querySelector("#net-time").textContent = "—";
  document.querySelector("#goal-progress").textContent = "—";
  document.querySelector("#goal-target").textContent = "—";
  const progress = document.querySelector(".progress-track");
  progress.setAttribute("aria-valuenow", "0");
  document.querySelector("#connection-label").textContent = "Conectado ao servidor";
  const date = data?.date ? new Date(`${data.date}T12:00:00`).toLocaleDateString() : "";
  updatedAt.textContent = date ? `Dados do dia ${date} · Atualizado agora` : "Conexão com o servidor ativa";
}

async function connect(authHeader) {
  const result = await readDashboard(authHeader);
  if (!result.authenticated) {
    sessionStorage.removeItem(credentialKey);
    return false;
  }
  sessionStorage.setItem(credentialKey, authHeader);
  render(result.data);
  showDashboard();
  return true;
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const username = document.querySelector("#username").value.trim();
  const password = document.querySelector("#password").value;
  try {
    const connected = await connect(basicHeader(username, password));
    if (!connected) loginError.hidden = false;
  } catch {
    loginError.hidden = false;
  }
});

document.querySelector("#refresh").addEventListener("click", async () => {
  const authHeader = sessionStorage.getItem(credentialKey);
  if (!authHeader) return showLogin();
  const button = document.querySelector("#refresh");
  button.disabled = true;
  try {
    const result = await readDashboard(authHeader);
    if (!result.authenticated) {
      sessionStorage.removeItem(credentialKey);
      return showLogin();
    }
    render(result.data);
  } catch {
    document.querySelector("#connection-label").textContent = "Servidor indisponível";
    updatedAt.textContent = "Não foi possível atualizar. Tente novamente.";
  } finally {
    button.disabled = false;
  }
});

async function start() {
  const authHeader = sessionStorage.getItem(credentialKey);
  if (authHeader) {
    try {
      if (await connect(authHeader)) return;
    } catch {
      // Show login if the saved session cannot reach the server.
      loginError.hidden = false;
    }
  }
  showLogin();
}

void start();
