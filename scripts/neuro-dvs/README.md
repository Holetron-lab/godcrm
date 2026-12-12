# НейроДВС scoped runtime

Синтетический контур для агента `neuro-dvs` (Agents `1784/275982`, space `7840`). Реальных данных автопарков нет.

## Состав

- `scoped-mcp.js` — executable MCP-server с инструментами `neuro_dvs_diagnose`, `neuro_dvs_vehicle_card`, `neuro_dvs_manual_page`, `neuro_dvs_ticket_create`.
- `package.json` и `package-lock.json` — standalone exact-pinned Node dependencies с integrity-хешами.
- `mock_ml/app.py` — исходный Mock ML, `POST /diagnose`.
- `mock_toir/app.py` — восстановленный по supplied OpenAPI/tests Mock ТОиР, `POST /tickets`.
- `ecosystem.config.cjs` — две persistent PM2-задачи, слушающие только `127.0.0.1:8001/8002`.
- `data/` — supplied synthetic fixtures.
- `tests/test_mocks.py` — исходные тесты заглушек без изменений.

В Claude Code runtime slugs: `mcp__neuro_dvs__neuro_dvs_diagnose`, `mcp__neuro_dvs__neuro_dvs_vehicle_card`, `mcp__neuro_dvs__neuro_dvs_manual_page`, `mcp__neuro_dvs__neuro_dvs_ticket_create`.

## Standalone-установка

Все команды выполняет только уполномоченный deploy executor после проверки release scope, backup и rollback. Источником должен быть чистый worktree reviewed committed SHA, а не живой edit-tree.

```bash
export NEURO_DVS_SHA='<new-reviewed-sha>'
export NEURO_DVS_RELEASE="/opt/godcrm-neuro-dvs-mcp.releases/$NEURO_DVS_SHA"
test ! -e "$NEURO_DVS_RELEASE"
install -d -m 0755 "$NEURO_DVS_RELEASE"
cp -a scripts/neuro-dvs/. "$NEURO_DVS_RELEASE/"
cd "$NEURO_DVS_RELEASE"
python3 -m venv .venv
.venv/bin/pip install --no-cache-dir -r requirements.txt
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
```

Перед переключением сохранить текущий release path, если symlink уже существует: `readlink -f /opt/godcrm-neuro-dvs-mcp`. Переключение не удаляет прежний release:

```bash
ln -sfn "$NEURO_DVS_RELEASE" /opt/godcrm-neuro-dvs-mcp.next
mv -Tf /opt/godcrm-neuro-dvs-mcp.next /opt/godcrm-neuro-dvs-mcp
```

## Persistent mocks

Первый запуск и сохранение PM2 process list:

```bash
pm2 start /opt/godcrm-neuro-dvs-mcp/ecosystem.config.cjs
pm2 save
```

После смены release symlink перезапустить только эти два mock-процесса:

```bash
pm2 restart neuro-dvs-mock-ml neuro-dvs-mock-toir --update-env
```

Health-check и состояние supervisor:

```bash
curl --fail --silent --show-error http://127.0.0.1:8001/health
curl --fail --silent --show-error http://127.0.0.1:8002/health
pm2 status neuro-dvs-mock-ml neuro-dvs-mock-toir
```

Остановка без удаления конфигурации:

```bash
pm2 stop neuro-dvs-mock-ml neuro-dvs-mock-toir
```

Rollback на заранее сохранённый standalone release, включая его `node_modules` и `.venv`:

```bash
export NEURO_DVS_PREVIOUS='/opt/godcrm-neuro-dvs-mcp.releases/<previous-reviewed-sha>'
test -x "$NEURO_DVS_PREVIOUS/scoped-mcp.js"
ln -sfn "$NEURO_DVS_PREVIOUS" /opt/godcrm-neuro-dvs-mcp.rollback
mv -Tf /opt/godcrm-neuro-dvs-mcp.rollback /opt/godcrm-neuro-dvs-mcp
pm2 restart neuro-dvs-mock-ml neuro-dvs-mock-toir --update-env
curl --fail --silent --show-error http://127.0.0.1:8001/health
curl --fail --silent --show-error http://127.0.0.1:8002/health
```

Mock ТОиР хранит заявки только в памяти процесса. Любой restart, включая rollback, очищает его историю и возвращает нумерацию к `TKT-0001`.

## MCP и CRM gate

`.mcp.json` запускает `scripts/neuro-dvs/scoped-mcp.js`. Без действующего CRM connector и gate token сервер отвечает пустым `tools/list`; каждый `tools/call` повторно проверяет gate.

После отдельного авторизованного deploy настройки сервера:

```dotenv
NEURO_DVS_MCP_AGENT_ID=275982
NEURO_DVS_MCP_SPACE_ID=7840
NEURO_DVS_MCP_COMMAND=/opt/godcrm-neuro-dvs-mcp/scoped-mcp.js
NEURO_DVS_ML_BASE_URL=http://127.0.0.1:8001
NEURO_DVS_TOIR_BASE_URL=http://127.0.0.1:8002
NEURO_DVS_DATA_PATH=/opt/godcrm-neuro-dvs-mcp/data/vehicles.json
NEURO_DVS_PDF_ROOT=/var/lib/business-crm-data/uploads/spaces/7820
```

`NEURO_DVS_MCP_*` задаются только на сервере. CLI provider автоматически выдаёт `GODCRM_MCP_GATE_TOKEN_NEURO_DVS_MCP` лишь закреплённым agent/space при активном connector. Создание connector и активация агента — отдельные операции после deploy; этот пакет их не выполняет.

Standalone launcher probe без gate token должен вернуть `ok: true` и `tool_count: 0`; это проверяет executable bit и Node dependencies, но не разрешает инструменты:

```bash
node --input-type=module -e 'import { probeStdioMcp } from "./backend/services/connectors/mcpProbe.js"; const result = await probeStdioMcp({ command: "/opt/godcrm-neuro-dvs-mcp/scoped-mcp.js" }); console.log(JSON.stringify(result)); if (!result.ok || result.tool_count !== 0) process.exit(1);'
```

`pdftotext` обязан быть установлен. PDF reader принимает только ключ из шести allowlisted руководств и физический 1-based номер страницы; пути и URL от caller не принимаются. Хеши dataset и PDF проверяются перед чтением.

## Проверки

```bash
python3 -m venv .venv
.venv/bin/pip install -r scripts/neuro-dvs/requirements.txt
cd scripts/neuro-dvs
../../.venv/bin/pytest -q
cd ../..
npx vitest run --configLoader runner \
  backend/__tests__/connectors/neuro-dvs-mcp.test.js \
  backend/__tests__/connectors/neuro-dvs-mcp-catalogue.test.js
```

HTTP tools делают один bounded POST без automatic retry. `neuro_dvs_ticket_create` вызывается только после явного подтверждения человеком точного payload; разработческие тесты используют изолированный test double и не создают заявку в запущенном Mock ТОиР.
