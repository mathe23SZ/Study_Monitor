const form = document.querySelector("#settings");
const message = document.querySelector("#message");

function setMessage(text, error = false) {
  message.textContent = text;
  message.style.color = error ? "#a11" : "#176b3a";
}

async function loadSettings() {
  const { config } = await chrome.storage.local.get({ config: null });
  if (!config) {
    document.querySelector("#deviceId").value = `estudos-${crypto.randomUUID().slice(0, 8)}`;
    return;
  }
  document.querySelector("#serverUrl").value = config.serverUrl;
  document.querySelector("#token").value = config.token;
  document.querySelector("#deviceId").value = config.deviceId;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setMessage("Conferindo conexão…");
  const urlText = document.querySelector("#serverUrl").value.trim().replace(/\/+$/, "");
  const token = document.querySelector("#token").value.trim();
  const deviceId = document.querySelector("#deviceId").value.trim();
  let serverUrl;
  try {
    serverUrl = new URL(urlText);
    if (!(["http:", "https:"].includes(serverUrl.protocol)) || serverUrl.username || serverUrl.password || serverUrl.search || serverUrl.hash || serverUrl.pathname !== "/") {
      throw new Error("Use somente o endereço base http(s)://IP:porta.");
    }
  } catch (error) {
    setMessage(error.message || "Endereço inválido.", true);
    return;
  }
  if (token.length < 32 || deviceId.length < 1 || deviceId.length > 100) {
    setMessage("Confira o token (mínimo 32 caracteres) e o nome do computador.", true);
    return;
  }

  const originPattern = `${serverUrl.origin}/*`;
  const granted = await chrome.permissions.request({ origins: [originPattern] });
  if (!granted) {
    setMessage("O Chrome precisa permitir conexão com o endereço do servidor.", true);
    return;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${serverUrl.origin}/api/v1/summary`, {
      headers: { "Authorization": `Bearer ${token}` },
      signal: controller.signal
    });
    if (!response.ok) {
      setMessage(response.status === 401 ? "Token inválido. Confira o token do servidor." : `Servidor respondeu com erro (${response.status}).`, true);
      return;
    }
    await chrome.storage.local.set({
      config: { serverUrl: serverUrl.origin, token, deviceId },
      lastSample: null
    });
    await chrome.runtime.sendMessage({ type: "configuration-updated" }).catch(() => {});
    setMessage("Conectado. O monitor já está observando os sites permitidos.");
  } catch {
    setMessage("Não foi possível alcançar o servidor. Confira se ele está ligado e na mesma rede.", true);
  } finally {
    clearTimeout(timeout);
  }
});

void loadSettings();
