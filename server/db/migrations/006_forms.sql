-- Módulo de questionários para os responsáveis: biblioteca de documentos, versões conferidas,
-- links individuais, respostas, documentos originais preenchidos e auditorias.
-- Migração apenas aditiva. Conteúdo clínico e pessoal sempre criptografado em "data"/"answers".

-- Biblioteca de Avaliações e Documentos
CREATE TABLE form_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code text NOT NULL,                              -- identificação única legível (ex.: AV-0003)
  status text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','arquivado')),
  data bytea NOT NULL,                             -- nome, descrição
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, code)
);

-- Cada versão é imutável depois de aprovada: formulários já enviados continuam apontando para a versão usada.
CREATE TABLE form_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE,
  version int NOT NULL,
  status text NOT NULL DEFAULT 'processando' CHECK (status IN ('processando','conferencia','aprovado','erro','substituido')),
  source_type text NOT NULL CHECK (source_type IN ('pdf','docx')),
  original_file_id uuid REFERENCES files(id) ON DELETE SET NULL,  -- arquivo exatamente como enviado
  blank_file_id uuid REFERENCES files(id) ON DELETE SET NULL,     -- cópia com os campos limpos (base do preenchimento)
  data bytea NOT NULL,                             -- estrutura extraída, mapeamento, auditoria da extração, conferência
  approved_at timestamptz,
  approved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, version)
);
CREATE INDEX form_versions_owner ON form_versions(owner_id, status);

-- Link individual enviado aos responsáveis (o token nunca é guardado; só o hash).
CREATE TABLE form_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'enviado' CHECK (status IN ('enviado','em_andamento','concluido','revogado')),
  expires_at timestamptz NOT NULL,
  opened_at timestamptz,
  last_activity_at timestamptz,
  completed_at timestamptz,
  access_count int NOT NULL DEFAULT 0,
  data bytea NOT NULL,                             -- versões selecionadas, mensagem, histórico de envios
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX form_requests_owner ON form_requests(owner_id, status, created_at DESC);
CREATE INDEX form_requests_patient ON form_requests(patient_id);

-- Respostas por questionário: o que os responsáveis informaram fica separado das alterações da terapeuta.
CREATE TABLE form_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES form_requests(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES form_versions(id),
  status text NOT NULL DEFAULT 'nao_iniciado' CHECK (status IN ('nao_iniciado','em_andamento','concluido','reaberto')),
  answers bytea,                                   -- respostas originais dos responsáveis
  data bytea NOT NULL,                             -- alterações da terapeuta (separadas), análise, esclarecimentos, histórico
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id, version_id)
);

-- Documentos originais preenchidos. Nunca sobrescritos: cada geração é uma nova linha.
CREATE TABLE form_outputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  response_id uuid NOT NULL REFERENCES form_responses(id) ON DELETE CASCADE,
  seq int NOT NULL,
  file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  pdf_file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  audit_status text NOT NULL CHECK (audit_status IN ('aprovado','pendente_revisao','erro_documento')),
  approved_at timestamptz,
  approved_by uuid REFERENCES users(id),
  data bytea NOT NULL,                             -- relatório da auditoria técnica e inteligente
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (response_id, seq)
);

-- Aprendizado controlado: correções aprovadas pela terapeuta (estrutura de documentos, nunca dados de pacientes).
CREATE TABLE form_learning (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX form_learning_owner ON form_learning(owner_id, kind, created_at DESC);

-- Índices de consulta (acompanhamento e painel).
CREATE INDEX IF NOT EXISTS form_requests_patient ON form_requests(owner_id, patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS form_responses_request ON form_responses(request_id);
CREATE INDEX IF NOT EXISTS form_responses_version ON form_responses(version_id);
CREATE INDEX IF NOT EXISTS form_outputs_response ON form_outputs(response_id, seq DESC);
CREATE INDEX IF NOT EXISTS form_versions_template ON form_versions(template_id, version DESC);
