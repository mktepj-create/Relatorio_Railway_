-- Aviso de senha fraca: marcado no login quando a senha digitada é fácil de adivinhar; limpo ao trocar a senha.
-- Não guarda a senha nem qualquer derivado dela.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_weak boolean NOT NULL DEFAULT false;
