-- Mailversand über Microsoft 365 (Microsoft Graph): App-Registrierung statt Postfach-Passwort.
-- Das Geheimnis liegt verschlüsselt wie das SMTP-Passwort (lib/secret-box); Ablaufdatum optional, für die Warnung.
ALTER TABLE mail_settings
  MODIFY COLUMN transport ENUM('smtp', 'file', 'graph') NOT NULL DEFAULT 'smtp',
  ADD COLUMN graph_tenant_id         VARCHAR(255)  NULL AFTER smtp_pass_enc,
  ADD COLUMN graph_client_id         VARCHAR(36)   NULL AFTER graph_tenant_id,
  ADD COLUMN graph_secret_enc        VARCHAR(1024) NULL AFTER graph_client_id,
  ADD COLUMN graph_secret_expires_on DATE          NULL AFTER graph_secret_enc;
