-- Importação de avaliações já realizadas (PDF, Word, imagens).
-- Migração apenas aditiva: nenhuma tabela ou dado existente é alterado.
-- Conteúdo (texto extraído, prévia, dados identificados) fica criptografado na coluna "data".

CREATE TABLE imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'processando'
    CHECK (status IN ('processando','revisao','concluido','erro','descartado')),
  file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  file_sha256 text NOT NULL,                -- arquivo idêntico já importado → duplicidade
  text_fingerprint text,                    -- texto normalizado idêntico (outra cópia/formato) → duplicidade
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,  -- criança escolhida/identificada
  report_id uuid REFERENCES reports(id) ON DELETE SET NULL,    -- relatório criado ao concluir
  data bytea NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX imports_owner ON imports(owner_id, status, created_at DESC);
CREATE INDEX imports_sha ON imports(owner_id, file_sha256);
CREATE INDEX imports_fp ON imports(owner_id, text_fingerprint);

-- Índices que faltavam para consultas frequentes do painel e do prontuário.
CREATE INDEX IF NOT EXISTS files_owner_sha ON files(owner_id, sha256);
CREATE INDEX IF NOT EXISTS reports_patient_date ON reports(patient_id, assessment_date);
CREATE INDEX IF NOT EXISTS goals_owner ON goals(owner_id, status);
CREATE INDEX IF NOT EXISTS attendances_owner ON attendances(owner_id, session_date);

