-- Panel de gestión: una cuenta con rol `admin` (no se puede registrar desde
-- la app; la crea el seed con ADMIN_EMAIL y ADMIN_PASSWORD), un catálogo de
-- profesiones y oficios que se edita desde ese panel, y datos de actividad
-- para saber quién usa la plataforma.

ALTER TABLE users DROP CONSTRAINT ck_users_role;
ALTER TABLE users ADD CONSTRAINT ck_users_role
  CHECK (role IN ('seeker', 'serviceSeeker', 'employer', 'tourist', 'admin'));

ALTER TABLE users ADD COLUMN last_login_at TIMESTAMPTZ(3) NULL;
ALTER TABLE users ADD COLUMN last_seen_at  TIMESTAMPTZ(3) NULL;
ALTER TABLE users ADD COLUMN login_count   INT NOT NULL DEFAULT 0;

-- Profesiones universitarias y oficios técnicos que se eligen en el perfil y
-- filtran el directorio. Antes vivían fijos en la app.
CREATE TABLE professions (
  id          BIGINT GENERATED ALWAYS AS IDENTITY CONSTRAINT pk_professions PRIMARY KEY,
  name        VARCHAR(120) NOT NULL,
  kind        VARCHAR(20)  NOT NULL
    CONSTRAINT ck_professions_kind CHECK (kind IN ('profesion', 'oficio')),
  -- Quién la agregó (sin clave foránea: el catálogo no depende de las cuentas).
  created_by  VARCHAR(64)  NULL,
  created_at  TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_professions_name ON professions (lower(name));
ALTER TABLE professions ENABLE ROW LEVEL SECURITY;

INSERT INTO professions (name, kind) VALUES
  ('Actividad Física', 'profesion'),
  ('Administración de Empresas', 'profesion'),
  ('Arquitectura', 'profesion'),
  ('Arte', 'profesion'),
  ('Biología', 'profesion'),
  ('Bioquímica', 'profesion'),
  ('Ciencia Política y Administración Pública', 'profesion'),
  ('Ciencias Ambientales', 'profesion'),
  ('Ciencias de la Comunicación', 'profesion'),
  ('Ciencias de la Educación', 'profesion'),
  ('Comercio Internacional', 'profesion'),
  ('Contaduría Pública', 'profesion'),
  ('Derecho', 'profesion'),
  ('Diseño Integral', 'profesion'),
  ('Economía', 'profesion'),
  ('Enfermería', 'profesion'),
  ('Farmacia', 'profesion'),
  ('Gestión del Turismo', 'profesion'),
  ('Información y Control de Gestión', 'profesion'),
  ('Ingeniería Agronómica', 'profesion'),
  ('Ingeniería Agropecuaria', 'profesion'),
  ('Ingeniería Agrícola', 'profesion'),
  ('Ingeniería Ambiental', 'profesion'),
  ('Ingeniería Civil', 'profesion'),
  ('Ingeniería Comercial', 'profesion'),
  ('Ingeniería Electromecánica', 'profesion'),
  ('Ingeniería Financiera', 'profesion'),
  ('Ingeniería Forestal', 'profesion'),
  ('Ingeniería Industrial', 'profesion'),
  ('Ingeniería Informática', 'profesion'),
  ('Ingeniería Petrolera', 'profesion'),
  ('Ingeniería Química', 'profesion'),
  ('Ingeniería de Alimentos', 'profesion'),
  ('Ingeniería de Control de Procesos', 'profesion'),
  ('Ingeniería del Petróleo y Gas Natural', 'profesion'),
  ('Ingeniería en Agrimensura', 'profesion'),
  ('Ingeniería en Agropecuaria', 'profesion'),
  ('Ingeniería en Materiales', 'profesion'),
  ('Ingeniería en Metalurgia', 'profesion'),
  ('Ingeniería en Redes y Telecomunicaciones', 'profesion'),
  ('Ingeniería en Robótica', 'profesion'),
  ('Ingeniería en Sistemas', 'profesion'),
  ('Lenguas Modernas y Filología Hispánica', 'profesion'),
  ('Medicina', 'profesion'),
  ('Medicina Veterinaria y Zootecnia', 'profesion'),
  ('Monitoreo Socioambiental', 'profesion'),
  ('Odontología', 'profesion'),
  ('Planificación Territorial', 'profesion'),
  ('Psicología', 'profesion'),
  ('Relaciones Internacionales', 'profesion'),
  ('Sociología', 'profesion'),
  ('Trabajo Social', 'profesion'),
  ('Zootecnia', 'profesion'),
  ('Fisioterapia y Kinesiología', 'profesion'),
  ('Nutrición y Dietética', 'profesion'),
  ('Construcciones Civiles', 'oficio'),
  ('Electricidad Industrial', 'oficio'),
  ('Electrónica', 'oficio'),
  ('Limpieza', 'oficio'),
  ('Mecánica General', 'oficio'),
  ('Soldadura', 'oficio'),
  ('Refrigeración', 'oficio'),
  ('Ofimática', 'oficio'),
  ('Plomería', 'oficio'),
  ('Electricidad', 'oficio'),
  ('Cocina', 'oficio'),
  ('Carpintería', 'oficio'),
  ('Jardinería', 'oficio'),
  ('Pintura', 'oficio'),
  ('Fotografía y video', 'oficio'),
  ('Diseño gráfico', 'oficio'),
  ('Desarrollo web', 'oficio'),
  ('Marketing digital', 'oficio'),
  ('Redacción y traducción', 'oficio'),
  ('Soporte técnico', 'oficio'),
  ('Reparación de celulares', 'oficio'),
  ('Repostería', 'oficio'),
  ('Artesanía', 'oficio'),
  ('Gestión cultural', 'oficio'),
  ('Cosmetología', 'oficio'),
  ('Peluquería', 'oficio'),
  ('Barbería', 'oficio'),
  ('Manicure y pedicure', 'oficio'),
  ('Maquillaje profesional', 'oficio'),
  ('Estética y spa', 'oficio'),
  ('Masajes y masoterapia', 'oficio'),
  ('Cejas y pestañas', 'oficio'),
  ('Depilación', 'oficio'),
  ('Costura y confección', 'oficio')
ON CONFLICT DO NOTHING;
