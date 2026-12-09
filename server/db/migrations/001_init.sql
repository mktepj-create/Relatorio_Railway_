-- Estrutura inicial. Conteúdo clínico fica criptografado (AES-256-GCM) na coluna "data" (bytea).
-- Colunas em texto puro guardam apenas o necessário para filtros e painel (datas, status, tipo).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'therapist' CHECK (role IN ('admin','therapist')),
  failed_attempts int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_sessions (
  id text PRIMARY KEY,                    -- sha256 do token (o token em si fica apenas no cookie)
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ip text,
  user_agent text
);
CREATE INDEX auth_sessions_user ON auth_sessions(user_id);

CREATE TABLE settings (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename bytea NOT NULL,
  mime text NOT NULL,
  size int NOT NULL,
  sha256 text NOT NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_owner ON files(owner_id);

CREATE TABLE patients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','arquivado')),
  next_reassessment date,
  archived_at timestamptz,
  data bytea NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX patients_owner ON patients(owner_id, status);

CREATE TABLE patient_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  doc_date date,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX patient_files_patient ON patient_files(patient_id);

CREATE TABLE templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'processando' CHECK (status IN ('processando','pronto','erro')),
  is_default boolean NOT NULL DEFAULT false,
  file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  source_type text,                       -- docx | pdf
  data bytea NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX templates_owner ON templates(owner_id);

CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  template_id uuid REFERENCES templates(id) ON DELETE SET NULL,
  reference_report_id uuid REFERENCES reports(id) ON DELETE SET NULL,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho','em_revisao','aprovado')),
  assessment_date date,
  approved_at timestamptz,
  approved_by uuid REFERENCES users(id),
  data bytea NOT NULL,                    -- etapas, respostas do formulário, análise, revisão
  content bytea,                          -- texto do relatório (seções)
  version int NOT NULL DEFAULT 1,
  content_version int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_owner ON reports(owner_id, status);
CREATE INDEX reports_patient ON reports(patient_id);

CREATE TABLE report_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  version_no int NOT NULL,
  reason text NOT NULL,
  content bytea NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, version_no)
);

CREATE TABLE chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_report ON chat_messages(report_id, created_at);

CREATE TABLE attendances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  session_date date NOT NULL,
  data bytea NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attendances_patient ON attendances(patient_id, session_date);

CREATE TABLE goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  term text NOT NULL CHECK (term IN ('curto','medio','longo')),
  status text NOT NULL DEFAULT 'ativo' CHECK (status IN ('sugerido','ativo','atingido','parcial','suspenso')),
  source_report_id uuid REFERENCES reports(id) ON DELETE SET NULL,
  data bytea NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX goals_patient ON goals(patient_id);

CREATE TABLE comparisons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  report_a uuid REFERENCES reports(id) ON DELETE CASCADE,
  report_b uuid REFERENCES reports(id) ON DELETE CASCADE,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comparisons_patient ON comparisons(patient_id);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity text,
  entity_id uuid,
  ip text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,  -- nunca contém conteúdo clínico
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_user ON audit_log(user_id, at DESC);
CREATE INDEX audit_log_entity ON audit_log(entity_id);

CREATE TABLE ai_calls (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  task text NOT NULL,
  model text,
  ok boolean NOT NULL,
  input_tokens int,
  output_tokens int,
  duration_ms int,
  error text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_calls_at ON ai_calls(at DESC);

CREATE TABLE client_errors (
  id bigserial PRIMARY KEY,
  user_id uuid,
  message text,
  stack text,
  url text,
  at timestamptz NOT NULL DEFAULT now()
);
