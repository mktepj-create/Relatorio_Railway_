-- Assistente: conversas, memória versionada, ações, tarefas, lembretes, notificações e aprendizado.
-- Conteúdo textual criptografado na coluna "data".

CREATE TABLE assistant_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data bytea NOT NULL,                       -- título e resumo
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistant_conversations_owner ON assistant_conversations(owner_id, updated_at DESC);

CREATE TABLE assistant_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant','system')),
  data bytea NOT NULL,                       -- texto exibido, texto pseudonimizado para contexto, ações, modo (voz/texto), avaliação
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistant_messages_conv ON assistant_messages(conversation_id, created_at);

-- Memória: "terapeuta" (preferências e processos dela) e "conhecimento" (conhecimento operacional da clínica).
-- Informações clínicas de pacientes NUNCA ficam aqui: permanecem no prontuário.
CREATE TABLE assistant_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('terapeuta','conhecimento')),
  category text NOT NULL,
  status text NOT NULL CHECK (status IN ('ativa','proposta','arquivada')),
  data bytea NOT NULL,                       -- texto, origem, evidências (referências), ocorrências
  occurrences int NOT NULL DEFAULT 1,
  activated_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistant_memories_owner ON assistant_memories(owner_id, status);

CREATE TABLE assistant_memory_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  memory_id uuid NOT NULL REFERENCES assistant_memories(id) ON DELETE CASCADE,
  version_no int NOT NULL,
  status text NOT NULL,
  data bytea NOT NULL,
  changed_by text NOT NULL,                  -- terapeuta | assistente | aprendizado
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (memory_id, version_no)
);

CREATE TABLE assistant_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES assistant_conversations(id) ON DELETE SET NULL,
  tool text NOT NULL,
  level int NOT NULL,
  status text NOT NULL CHECK (status IN ('executada','pendente','confirmada','cancelada','falhou','expirada')),
  data bytea NOT NULL,                       -- parâmetros, resumo, resultado, erro
  confirmed_via text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX assistant_actions_owner ON assistant_actions(owner_id, created_at DESC);

CREATE TABLE assistant_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','concluida')),
  due_at timestamptz,
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
  report_id uuid REFERENCES reports(id) ON DELETE SET NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX assistant_tasks_owner ON assistant_tasks(owner_id, status);

CREATE TABLE assistant_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  due_at timestamptz NOT NULL,
  recurrence text NOT NULL DEFAULT 'nenhuma' CHECK (recurrence IN ('nenhuma','diaria','semanal','mensal')),
  status text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','concluido')),
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistant_reminders_owner ON assistant_reminders(owner_id, status, due_at);

CREATE TABLE notification_state (
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key text NOT NULL,
  dismissed_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, key)
);

-- Métricas de qualidade: quanto do texto gerado a terapeuta precisou editar até aprovar.
CREATE TABLE quality_metrics (
  id bigserial PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  generated_at timestamptz,
  approved_at timestamptz NOT NULL DEFAULT now(),
  edit_ratio real NOT NULL,
  sections jsonb NOT NULL DEFAULT '{}'::jsonb, -- apenas chave da seção → proporção (sem texto)
  memory_ids uuid[] NOT NULL DEFAULT '{}'
);
CREATE INDEX quality_metrics_owner ON quality_metrics(owner_id, approved_at);

CREATE TABLE learning_events (
  id bigserial PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id uuid REFERENCES reports(id) ON DELETE SET NULL,
  kind text NOT NULL,                        -- correcao_relatorio | feedback
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','processado','falhou')),
  data bytea NOT NULL,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX learning_events_owner ON learning_events(owner_id, created_at DESC);

-- Registros de atendimento ganham o tipo (atendimento | nota de prontuário) dentro de "data"; nada a alterar aqui.
-- Agenda de atendimentos do paciente fica no cadastro (criptografado).
