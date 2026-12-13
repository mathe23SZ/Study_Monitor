const names = {
  "mvnigma.com.br": "Mvnigma",
  "estudativa.com.br": "Estudativa",
  "pt.duolingo.com": "Duolingo"
};

function formatTime(raw) {
  if (!raw) return "nunca";
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? "nunca" : date.toLocaleString();
}

chrome.runtime.sendMessage({ type: "get-status" }, (status) => {
  if (chrome.runtime.lastError || !status) {
    document.querySelector("#state").textContent = "Monitor iniciando…";
    return;
  }
  const snapshot = status.snapshot;
  const state = !status.configured
    ? "Configure o servidor para iniciar."
    : snapshot?.state === "active"
      ? "Contando tempo líquido agora."
      : snapshot?.state === "idle"
        ? "Site permitido aberto; inatividade detectada."
        : "Aguardando um site permitido na aba ativa.";
  document.querySelector("#state").textContent = state;
  document.querySelector("#site").textContent = snapshot?.domain ? `Site: ${names[snapshot.domain] || snapshot.domain}` : "";
  document.querySelector("#sync").textContent = `Eventos aguardando envio: ${status.queued}\nÚltima sincronização: ${formatTime(status.lastSyncAt)}`;
});

document.querySelector("#configure").addEventListener("click", () => chrome.runtime.openOptionsPage());
