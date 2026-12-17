-- Relatório consolidado: documentos-fonte (arquivos enviados, documentos do prontuário ou relatórios já existentes)
-- lidos individualmente e cruzados para gerar um único relatório. Migração apenas aditiva.
-- Texto extraído, leitura da IA e metadados ficam criptografados em "data".

CREATE TABLE report_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('arquivo','relatorio')),
  status text NOT NULL DEFAULT 'processando' CHECK (status IN ('processando','lido','erro')),
  file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  origin_report_id uuid REFERENCES reports(id) ON DELETE SET NULL,
  file_sha256 text,
  doc_date date,
  data bytea NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_sources_report ON report_sources(report_id, created_at);
CREATE INDEX report_sources_owner ON report_sources(owner_id, status);
