# GOD CRM → локальный Blender render-worker

Пакет для пространства **7828 «Blender + Seedance»** и master A
`https://app.godcrm.ai`. Mac сам опрашивает CRM по исходящему HTTPS.
Публичный URL, cloudflared, проброс портов и MCP-аддон Blender не используются.
Шаблоны доставляются только из выделенного каталога master A с проверкой SHA-256.
Изменений в backend пакет не требует; в очереди используется поле `template_url`.

## Контракт

1. Worker читает строки `queued` только из настроенной таблицы и только со
   `space_id=7828`, ожидаемым `agent_user_id` и своим `assigned_worker`.
2. При каждом задании заново вызывает `/auth/me` и
   `/spaces/7828/tables-available`. Токен должен принадлежать отдельному
   agent-user с ролью editor только в этом пространстве, не владельцу и не
   глобальному администратору.
3. Разрешены только шаблоны из `manifest.json` с совпадающим SHA-256: сцена 8
   (120 кадров, Eevee) и сцена 1 (216 кадров, Cycles). Worker перечитывает
   manifest перед каждым опросом, поэтому установленный шаблон не требует
   перезапуска. Если у queued-задания есть `template_url`, worker скачивает
   новую версию только из `/uploads/blender-worker/` или `/uploads/spaces/7828/`
   на `https://app.godcrm.ai`, проверяет размер, SHA-256 и синтаксис,
   атомарно обновляет manifest и сразу
   использует шаблон. Существующий ID с другим hash не перезаписывается.
   Другие шаблоны, пути, параметры и поля кода отклоняются.
4. `claim_id` и состояние сохраняются в SQLite **до** сетевых операций и
   запуска Blender. После таймаута повторяются claim/upload/complete, но не
   рендер. Уже загруженный файл восстанавливается по уникальному description.
5. Blender запускается отдельным процессом с двумя потоками, лимитами CPU,
   размера файла и wall-clock timeout. На macOS `sandbox-exec` запрещает сеть
   и запись вне рабочей папки; чтение ограничено системными файлами, пакетом
   Blender, утверждённым шаблоном и рабочей папкой задания.
6. После рендера `ffprobe` проверяет H.264, 720×1280, 24 fps и число кадров
   шаблона; `ffmpeg` декодирует весь файл. Загруженные байты скачиваются и
   сравниваются с локальным SHA-256 до статуса `completed`.
7. Строка `cancel_requested` останавливает процесс. Падение посреди рендера
   становится `failed/render_interrupted`; автоматического повтора нет. Явная
   повторная постановка той же строки в `queued` создаёт новый `claim_id` и
   запускает задание заново.

Один `worker_id` должен использоваться только одним запущенным экземпляром.
Локальный flock не даёт запустить два экземпляра на этом Mac; общий table API
не является распределённой блокировкой между несколькими компьютерами.

## Требования на Mac

- macOS Ventura 13.7.8, Blender **4.4.3**;
- Python 3.12+ без сторонних Python-пакетов;
- `ffmpeg` и `ffprobe` в `/usr/local/bin` (Intel Mac);
- `/usr/bin/sandbox-exec` из macOS;
- свободные 2–3 ГБ для пакета, временных файлов и результата.

## Таблица очереди

В пространстве 7828 используется очередь `blender_render_queue`
(`table_id=101113`) в проекте «Мартин Иден» (`project_id=8434`). Таблица должна
быть видна в навигации (`show_in_nav=true`), иначе scope-preflight её не увидит.
Для другой установки `table_id` записывается в локальный config, а не в worker.

| column_name | Тип | Назначение |
|---|---|---|
| `title` | text | Читаемое название |
| `status` | text | `queued`, `rendering`, `cancel_requested`, `completed`, `failed`, `cancelled` |
| `space_id` | number | Всегда `7828` |
| `agent_user_id` | number | ID выделенного agent-user |
| `assigned_worker` | text | `joel-imac-2017` |
| `template_id` | text | `martin-eden-scene08-previz-v1` |
| `template_sha256` | text | Ожидаемый SHA-256 шаблона |
| `template_url` | text | Необязательный HTTPS URL новой версии из `/uploads/blender-worker/`; worker сам устанавливает её после проверки hash |
| `parameters_json` | text | Строгий JSON параметров пилота |
| `claim_id` | text | UUID попытки, заполняет worker |
| `result_url` | text | Относительный URL MP4; text выбран, потому что strict URL-валидатор требует абсолютный URL |
| `result_file_id` | text | ID файла CRM |
| `result_sha256` | text | SHA-256 проверенного MP4 |
| `error` | text | Машинная причина без локальных путей |
| `started_at` | text | UTC ISO-8601 |
| `finished_at` | text | UTC ISO-8601 |

Текущие approved hash сценариев:

```text
martin-eden-scene08-previz-v1  6830af7e45d4bdb3d3c0013707f7610e962e45fd6e24a7608964a02f165eb3a3
martin-eden-scene01-previz-v1  03e32663a72673f312791b4703f2172dfc458dcee00238b5391c91ea990a7106
```

Пример `data` новой строки:

```json
{
  "title": "Сцена 8 — серый 3D-аниматик",
  "status": "queued",
  "space_id": 7828,
  "agent_user_id": 17,
  "assigned_worker": "joel-imac-2017",
  "template_id": "martin-eden-scene08-previz-v1",
  "template_sha256": "6830af7e45d4bdb3d3c0013707f7610e962e45fd6e24a7608964a02f165eb3a3",
  "parameters_json": "{\"width\":720,\"height\":1280,\"fps\":24,\"frames\":120,\"engine\":\"BLENDER_EEVEE_NEXT\"}"
}
```

`agent_user_id=17` здесь только пример структуры: для установки нужен ID именно
выделенного render-agent, а не Joel Ocean.

## Установка после выдачи пакета и credential

1. Распаковать пакет в `~/Downloads/blender-render-worker` и сверить SHA-256
   ZIP с переданным отдельно значением.
2. Скопировать `config.example.json` в `config.json`, указать реальные
   `table_id`, `agent_user_id`, домашний `state_dir` и пути к ffmpeg.
   Права: `chmod 600 config.json`.
3. Получить access JWT выделенного agent-user через разрешённый владельцем
   канал. Не отправлять token/config в чат и не использовать API key:
   `/auth/me` принимает JWT. Срок JWT ограничен настройками CRM; после 401
   нужен новый токен через тот же канал. Ротация для постоянной службы —
   отдельный эксплуатационный шаг, не скрытая возможность пакета.
4. В Terminal, не записывая токен в историю команды:

   ```bash
   cd "$HOME/Downloads/blender-render-worker"
   read -s GODCRM_TOKEN
   export GODCRM_TOKEN
   python3 worker.py --config config.json --preflight
   ```

   После ввода токена нажать Return. Ожидается JSON с `ok:true`, space 7828 и
   approved template. При 401/403, `missing_*`, `blender_4_4_3_required` или
   `table_scope_mismatch` остановиться и передать код ошибки разработчику.
5. Запустить в том же Terminal:

   ```bash
   python3 worker.py --config config.json
   ```

   Terminal и Mac должны оставаться включёнными. Для одного прогона есть
   `--once`. Сначала выполнить локальную приёмку; launchd не настраивать.
6. Создать одну строку пилота. Видео появится в `result_url`, а hash — в
   `result_sha256`. Для отмены установить `status=cancel_requested`.

Worker хранит состояние, журнал и MP4 только в `state_dir`. В Terminal пишет
INFO-строки «Взял / Рендерю / Загружаю / Готово / Пропустил». Остановка —
`Ctrl+C`; второй терминал не нужен. Удаление пакета не трогает Blender или
другие проекты.

## Проверки разработчика

```bash
python3 -m unittest test_worker.py -v
```

На Linux/Python 3.12: **22 теста PASS**. Проверены scope, запрет кода и других
путей/шаблонов, hash manifest, отказ HTTP 4xx, восстановление после timeout без
повторного рендера и повторного upload, повторная постановка failed-задания,
отмена процесса, Mac sandbox/locale/CPU-правила, обход 403 при листинге файлов,
INFO-прогресс, SHA-256 результата и полное декодирование тестового H.264. Тесты
используют fake CRM и fake Blender там, где это указано.

Реальные задания 260825 (сцена 8) и 261908 (сцена 1) уже прошли на iMac и были
приняты владельцем. Этот пакет переносит накопленные live-правки в репозиторий;
после его отдельной установки на Mac preflight и один новый рендер нужно повторить.
Деплой и restart Ring 0 разработчик не выполняет.

## Источники API Blender 4.4

- [RenderSettings: Eevee, fps, resolution, threads](https://docs.blender.org/api/4.4/bpy.types.RenderSettings.html)
- [FFmpegSettings: MPEG4/H.264/no audio](https://docs.blender.org/api/4.4/bpy.types.FFmpegSettings.html)
- [WaveModifier: непрерывная анимация воды](https://docs.blender.org/api/4.4/bpy.types.WaveModifier.html)
