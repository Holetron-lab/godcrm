export async function up(knex) {
  const client = knex.client.config.client;
  if (client !== 'pg' && client !== 'postgresql') return;

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS vk_channels (
      connector_id           BIGINT PRIMARY KEY REFERENCES space_connectors(id) ON DELETE CASCADE,
      space_id               INTEGER NOT NULL,
      group_id               BIGINT NOT NULL,
      transport              TEXT NOT NULL CHECK (transport IN ('callback', 'longpoll')),
      api_version            TEXT NOT NULL DEFAULT '5.199',
      callback_public_id     TEXT UNIQUE,
      callback_token_prefix  TEXT,
      callback_token_hash    TEXT,
      callback_secret_hash   TEXT,
      callback_server_id     BIGINT,
      longpoll_ts            TEXT,
      lease_owner            TEXT,
      lease_expires_at       TIMESTAMPTZ,
      health                 TEXT NOT NULL DEFAULT 'pending',
      gap_detected_at        TIMESTAMPTZ,
      last_event_at          TIMESTAMPTZ,
      last_error             TEXT,
      created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await knex.raw('CREATE INDEX IF NOT EXISTS idx_vk_channels_longpoll ON vk_channels(transport, lease_expires_at)');
  await knex.raw('CREATE INDEX IF NOT EXISTS idx_vk_channels_space ON vk_channels(space_id, group_id)');

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS vk_events (
      id             BIGSERIAL PRIMARY KEY,
      connector_id   BIGINT NOT NULL REFERENCES space_connectors(id) ON DELETE CASCADE,
      event_id       TEXT NOT NULL,
      event_type     TEXT NOT NULL,
      source         TEXT NOT NULL CHECK (source IN ('callback', 'longpoll')),
      payload        JSONB NOT NULL,
      status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'failed')),
      retry_count    INTEGER NOT NULL DEFAULT 0,
      error_message  TEXT,
      received_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      processed_at   TIMESTAMPTZ,
      UNIQUE (connector_id, event_id)
    )
  `);
  await knex.raw("CREATE INDEX IF NOT EXISTS idx_vk_events_pending ON vk_events(received_at) WHERE status = 'pending'");

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS vk_conversations (
      id                 BIGSERIAL PRIMARY KEY,
      connector_id       BIGINT NOT NULL REFERENCES space_connectors(id) ON DELETE CASCADE,
      peer_id            BIGINT NOT NULL,
      author_profile     JSONB NOT NULL DEFAULT '{}'::jsonb,
      consent_state      TEXT NOT NULL DEFAULT 'unknown' CHECK (consent_state IN ('unknown', 'allowed', 'denied')),
      unread_count       INTEGER NOT NULL DEFAULT 0,
      is_important       BOOLEAN NOT NULL DEFAULT false,
      is_answered        BOOLEAN NOT NULL DEFAULT false,
      crm_contact_row_id BIGINT,
      last_message_at    TIMESTAMPTZ,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (connector_id, peer_id)
    )
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS vk_messages (
      id               BIGSERIAL PRIMARY KEY,
      connector_id     BIGINT NOT NULL REFERENCES space_connectors(id) ON DELETE CASCADE,
      conversation_id  BIGINT NOT NULL REFERENCES vk_conversations(id) ON DELETE CASCADE,
      event_id         BIGINT REFERENCES vk_events(id) ON DELETE SET NULL,
      vk_message_id    BIGINT,
      conversation_message_id BIGINT,
      direction        TEXT NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
      text             TEXT NOT NULL DEFAULT '',
      attachments      JSONB NOT NULL DEFAULT '[]'::jsonb,
      raw_payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
      idempotency_key  TEXT,
      random_id        INTEGER,
      outbox_status    TEXT CHECK (outbox_status IN ('pending', 'sending', 'sent', 'failed')),
      error_message    TEXT,
      sent_at          TIMESTAMPTZ,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (connector_id, idempotency_key)
    )
  `);
  await knex.raw('CREATE INDEX IF NOT EXISTS idx_vk_messages_conversation ON vk_messages(conversation_id, id DESC)');
  await knex.raw("CREATE INDEX IF NOT EXISTS idx_vk_messages_outbox ON vk_messages(created_at) WHERE outbox_status = 'pending'");

  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'godcrm') THEN
        EXECUTE 'ALTER TABLE vk_channels OWNER TO godcrm';
        EXECUTE 'ALTER TABLE vk_events OWNER TO godcrm';
        EXECUTE 'ALTER TABLE vk_conversations OWNER TO godcrm';
        EXECUTE 'ALTER TABLE vk_messages OWNER TO godcrm';
        EXECUTE 'ALTER SEQUENCE vk_events_id_seq OWNER TO godcrm';
        EXECUTE 'ALTER SEQUENCE vk_conversations_id_seq OWNER TO godcrm';
        EXECUTE 'ALTER SEQUENCE vk_messages_id_seq OWNER TO godcrm';
      END IF;
    END $$;
  `);
}

export async function down(knex) {
  const client = knex.client.config.client;
  if (client !== 'pg' && client !== 'postgresql') return;
  await knex.raw('DROP TABLE IF EXISTS vk_messages');
  await knex.raw('DROP TABLE IF EXISTS vk_events');
  await knex.raw('DROP TABLE IF EXISTS vk_conversations');
  await knex.raw('DROP TABLE IF EXISTS vk_channels');
}
