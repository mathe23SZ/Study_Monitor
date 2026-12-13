# Monitor de Estudos — Etapas 1 e 2

Coletor local para Google Chrome e painel web servido pelo receptor Python na rede local. O painel calcula o tempo líquido a partir dos eventos armazenados, permite configurar uma meta diária e alternar entre hoje e a semana atual.

## Sites monitorados

- `mvnigma.com.br` e seus subdomínios;
- `estudativa.com.br` e seus subdomínios;
- `pt.duolingo.com`.

Só são guardados o domínio, horários e segundos contados. Caminhos completos, títulos de páginas, conteúdo, teclas e capturas de tela não são coletados.

## Significado dos tempos

- **Bruto:** tempo com um site permitido na aba ativa do Chrome, incluindo inatividade.
- **Líquido:** tempo bruto enquanto o Chrome informa atividade do usuário. O Chrome passa a marcar inatividade após 10 minutos sem entrada de teclado ou mouse; a partir daí o líquido pausa.
- Abas de estudo em segundo plano e janelas do Chrome sem foco não contam.

O coletor amostra a cada 30 segundos. Para evitar contar longos intervalos quando o computador ou navegador acorda, cada amostra registra no máximo 30 segundos. Por isso os totais têm precisão aproximada de até 30 segundos.

## Iniciar o receptor no computador servidor

1. Instale Python 3.10 ou mais recente.
2. Abra PowerShell nesta pasta e execute:

   ```powershell
   python monitor.py
   ```

   Em algumas instalações do Windows, use `py -3 monitor.py`.
3. Na primeira execução, o servidor cria `server_config.json` com o token da API, usuário e senha do painel, e `data/study_monitor.sqlite3` para armazenar os eventos. Copie o token mostrado no terminal para a extensão e guarde as credenciais do painel. Se já existir uma configuração da Etapa 1, o servidor acrescenta credenciais do painel automaticamente e mostra a senha gerada no terminal.
4. Descubra o IPv4 da rede local do servidor com `ipconfig`. A URL será `http://IP-DO-SERVIDOR:8765`, por exemplo `http://192.168.1.20:8765`.
5. Permita conexões de entrada na porta TCP 8765 para o perfil **Privado** do Windows Firewall. Não configure encaminhamento dessa porta no roteador.
6. No computador servidor, abra `http://127.0.0.1:8765`; em outro computador da rede, abra `http://IP-DO-SERVIDOR:8765`. Entre com o usuário e a senha de painel exibidos quando as credenciais foram criadas.

O receptor escuta em todas as interfaces IPv4 e rejeita clientes cujo endereço não seja privado/loopback. Os eventos da extensão usam token Bearer; o painel usa credenciais HTTP Basic independentes. A página e a rota do painel ficam restritas a endereços locais/privados. Os segredos ficam em `server_config.json`; não compartilhe esse arquivo. O endpoint de saúde sem autenticação é `http://127.0.0.1:8765/health`.

## Instalar a extensão no computador monitorado

1. Copie a pasta `chrome_extension` para o computador monitorado.
2. Abra `chrome://extensions` no Chrome, ative **Modo do desenvolvedor** e clique em **Carregar sem compactação**.
3. Selecione a pasta `chrome_extension`.
4. Abra **Detalhes → Opções da extensão** (ou clique em **Configurar servidor** no menu da extensão).
5. Informe a URL local do servidor, o token mostrado no terminal servidor e um nome para o computador. Clique em **Salvar e conectar** e permita a conexão ao endereço local quando o Chrome perguntar.
6. Confirme que a extensão mostra “Conectado” e que o ícone apresenta `ON` durante atividade num site permitido. `Zz` significa que o site está aberto, mas o Chrome detectou inatividade.

O Chrome pode precisar ser fechado e reaberto depois de carregar/atualizar a extensão. Ela inicia automaticamente com o Chrome após instalada.

## Cálculos e períodos do painel

- O tempo líquido soma `net_seconds` persistidos para a data local do servidor.
- A meta diária inicial é **60 minutos**. Ela pode ser alterada pelo botão **Editar meta** no painel e fica armazenada no SQLite. O intervalo permitido é de 1 a 1.440 minutos.
- **1 dia** mostra o total de hoje e o progresso contra a meta diária.
- **7 dias** mostra o total de segunda a domingo da semana atual, um gráfico diário e quantos dos sete dias atingiram a meta diária.
- A coleta trabalha em amostras de 30 segundos, então os totais têm precisão aproximada de até 30 segundos.

## API disponível nesta etapa

- `GET /health` — estado do receptor;
- `POST /api/v1/pulses` — gravação autenticada de eventos;
- `GET /api/v1/summary?date=AAAA-MM-DD` — totais brutos/líquidos e divisão por domínio para a data. Sem `date`, usa a data local do servidor.
- `GET /api/v1/dashboard?range=day|week` — dados calculados para hoje ou para a semana atual, protegido pelas credenciais HTTP Basic.
- `PUT /api/v1/settings/daily-goal` — atualiza a meta diária, protegido pelas credenciais HTTP Basic; recebe `{"daily_goal_minutes": 60}`.

O painel é responsivo e não usa serviços ou fontes externas. A meta e os totais são servidos pela API na mesma origem do painel.

## Observações

- Mantenha o servidor ligado durante os estudos. Se ficar indisponível, a extensão guarda eventos localmente e tenta reenviá-los; eventos repetidos não duplicam os totais.
- O login do painel dura apenas a sessão atual do navegador. Para alterar o usuário/senha, edite `dashboard_user` e `dashboard_password` em `server_config.json` e reinicie o servidor.
- A fila local é limitada a 10.000 amostras (cerca de 3,5 dias de coleta contínua); se ultrapassar o limite, as amostras mais antigas são descartadas.
- O protótipo `monitor.exe` existente é antigo e não faz parte deste monitor. Ele pode renomear executáveis de jogos; não o execute. O novo `monitor.py` não bloqueia nem altera outros programas.
- Esta configuração usa HTTP na rede local. Use somente numa rede confiável e não exponha a porta na internet.
