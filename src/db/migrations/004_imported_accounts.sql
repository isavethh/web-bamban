-- Cuentas cargadas desde listas de egresados (Escuela Taller, institutos...).
--
-- La persona no conoce la contraseña: la cuenta queda «por activar»
-- (`claimable`) y la toma quien se registre con ese mismo correo, siempre que
-- nadie haya entrado antes. `source` dice de qué lista vino.
ALTER TABLE users ADD COLUMN claimable BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN source VARCHAR(120) NULL;

INSERT INTO professions (name, kind) VALUES ('Panadería', 'oficio')
ON CONFLICT DO NOTHING;
