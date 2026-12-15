import { MigrationInterface, QueryRunner } from 'typeorm';

/** Portal público por proyecto y las solicitudes que recibe. */
export class Requests1797500000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      -- El portal público sube adjuntos sin usuario.
      ALTER TABLE files ALTER COLUMN uploaded_by DROP NOT NULL;

      CREATE TABLE request_portals (
        project_id           uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        slug                 varchar(120) NOT NULL UNIQUE,
        is_enabled           boolean NOT NULL DEFAULT false,
        is_reception_enabled boolean NOT NULL DEFAULT true,
        categories           jsonb NOT NULL,
        updated_at           timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE requests (
        id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id              uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        project_id             uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        code                   varchar(80) NOT NULL UNIQUE,
        tracking_token         varchar(64) NOT NULL UNIQUE,
        requester_name         varchar(120) NOT NULL,
        requester_email        varchar(254),
        requester_phone        varchar(40),
        space_location         varchar(160) NOT NULL,
        category               varchar(20) NOT NULL
                               CHECK (category IN ('maintenance', 'cleaning', 'security', 'admin', 'complaint', 'other')),
        description            text NOT NULL,
        status                 varchar(20) NOT NULL DEFAULT 'RECEIVED'
                               CHECK (status IN ('RECEIVED', 'IN_REVIEW', 'ASSIGNED', 'IN_PROGRESS',
                                                 'WAITING_REQUESTER', 'RESOLVED', 'CLOSED', 'REJECTED')),
        priority               varchar(10) NOT NULL DEFAULT 'medium'
                               CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
        assignee_id            uuid REFERENCES users(id),
        assignment_id          uuid REFERENCES assignments(id) ON DELETE SET NULL,
        rejection_reason       text,
        resolution_description text,
        created_at             timestamptz NOT NULL DEFAULT now(),
        updated_at             timestamptz NOT NULL DEFAULT now(),
        resolved_at            timestamptz,
        closed_at              timestamptz
      );
      CREATE INDEX ix_requests_tenant ON requests (tenant_id, created_at DESC);

      CREATE TABLE request_activities (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        request_id uuid NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
        type       varchar(30) NOT NULL,
        author_id  uuid REFERENCES users(id),
        content    text NOT NULL,
        metadata   jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX ix_request_activities ON request_activities (request_id, created_at);

      CREATE TABLE request_lookup_codes (
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        email      varchar(254) NOT NULL,
        code_hash  char(64) NOT NULL,
        attempts   smallint NOT NULL DEFAULT 0,
        sent_at    timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        PRIMARY KEY (project_id, email)
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE request_lookup_codes, request_activities, requests, request_portals;
      DELETE FROM files WHERE uploaded_by IS NULL;
      ALTER TABLE files ALTER COLUMN uploaded_by SET NOT NULL;
    `);
  }
}
