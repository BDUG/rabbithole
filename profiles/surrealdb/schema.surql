-- RabbitHole shared workspace store schema. Keep this additive and repeatable:
-- SurrealDB imports it on startup and clients may deploy the same definitions.
DEFINE TABLE IF NOT EXISTS workspace_record SCHEMAFULL PERMISSIONS NONE;
DEFINE FIELD IF NOT EXISTS schemaVersion ON TABLE workspace_record TYPE int;
DEFINE FIELD IF NOT EXISTS tenantId ON TABLE workspace_record TYPE string;
DEFINE FIELD IF NOT EXISTS workspaceId ON TABLE workspace_record TYPE string;
DEFINE FIELD IF NOT EXISTS recordType ON TABLE workspace_record TYPE string;
DEFINE FIELD IF NOT EXISTS recordId ON TABLE workspace_record TYPE string;
DEFINE FIELD IF NOT EXISTS revision ON TABLE workspace_record TYPE string;
DEFINE FIELD OVERWRITE parentRevision ON TABLE workspace_record TYPE option<string | null>;
DEFINE FIELD IF NOT EXISTS createdAt ON TABLE workspace_record TYPE string;
DEFINE FIELD IF NOT EXISTS updatedAt ON TABLE workspace_record TYPE string;
DEFINE FIELD IF NOT EXISTS actorId ON TABLE workspace_record TYPE string;
DEFINE FIELD IF NOT EXISTS contentHash ON TABLE workspace_record TYPE string;
DEFINE FIELD IF NOT EXISTS payload ON TABLE workspace_record TYPE object FLEXIBLE;
DEFINE INDEX IF NOT EXISTS workspace_record_identity ON TABLE workspace_record FIELDS tenantId, workspaceId, recordType, recordId, revision UNIQUE;
