import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import type { FileMetadata, FileTarget } from './files.types';

export interface FileRow {
  id: string;
  entityType: string;
  entityId: string;
  collection: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  metadata: FileMetadata;
  uploadedBy: string | null;
  createdAt: Date;
  storageKey: string;
}

export interface NewFile {
  id: string;
  collection: string;
  uploadedBy: string | null;
  storageKey: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  metadata: FileMetadata;
}

const COLUMNS = `f.id, f.entity_type AS "entityType", f.entity_id AS "entityId", f.collection,
  f.file_name AS "fileName", f.mime_type AS "mimeType", f.file_size_bytes::int AS "sizeBytes",
  f.metadata, f.uploaded_by AS "uploadedBy", f.created_at AS "createdAt", f.storage_key AS "storageKey"`;

/** SQL de archivos. Las tablas de las entidades salen del registro, nunca del cliente. */
@Injectable()
export class FilesRepository {
  /** ¿Existe la entidad en este tenant? Con `forWrite` exige además que admita cambios. */
  async entityExists(
    db: EntityManager,
    target: FileTarget,
    tenantId: string,
    entityId: string,
    forWrite = false,
  ): Promise<boolean> {
    const extra = forWrite && target.writableWhen ? ` AND ${target.writableWhen}` : '';
    const rows = await db.query(
      `SELECT 1 FROM ${target.table} e WHERE e.id = $1 AND e.tenant_id = $2${extra}`,
      [entityId, tenantId],
    );
    return rows.length > 0;
  }

  /** Bloquea el tenant (serializa subidas concurrentes) y devuelve su estado y cuota. */
  async lockTenantStorage(
    tx: EntityManager,
    tenantId: string,
  ): Promise<{ status: string; limitBytes: number } | null> {
    const [row] = await tx.query(
      `SELECT t.status, p.storage_limit_bytes::float8 AS "limitBytes"
         FROM tenants t JOIN plans p ON p.id = t.plan_id
        WHERE t.id = $1
        FOR UPDATE OF t`,
      [tenantId],
    );
    return row ?? null;
  }

  async usedBytes(db: EntityManager, tenantId: string): Promise<number> {
    const [row] = await db.query(
      `SELECT COALESCE(sum(file_size_bytes), 0)::float8 AS used FROM files WHERE tenant_id = $1`,
      [tenantId],
    );
    return row.used;
  }

  async count(
    db: EntityManager,
    tenantId: string,
    entityType: string,
    entityId: string,
    collection: string,
  ): Promise<number> {
    const [row] = await db.query(
      `SELECT count(*)::int AS total FROM files
        WHERE tenant_id = $1 AND entity_type = $2 AND entity_id = $3 AND collection = $4`,
      [tenantId, entityType, entityId, collection],
    );
    return row.total;
  }

  async insert(
    tx: EntityManager,
    tenantId: string,
    entityType: string,
    entityId: string,
    file: NewFile,
  ): Promise<FileRow> {
    const [row] = await tx.query(
      `INSERT INTO files AS f (id, tenant_id, entity_type, entity_id, collection, uploaded_by,
                               storage_key, file_name, mime_type, file_size_bytes, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${COLUMNS}`,
      [
        file.id,
        tenantId,
        entityType,
        entityId,
        file.collection,
        file.uploadedBy,
        file.storageKey,
        file.fileName,
        file.mimeType,
        file.sizeBytes,
        JSON.stringify(file.metadata),
      ],
    );
    return row;
  }

  list(
    db: EntityManager,
    tenantId: string,
    entityType: string,
    entityId: string,
    collection: string,
  ): Promise<FileRow[]> {
    return db.query(
      `SELECT ${COLUMNS} FROM files f
        WHERE f.tenant_id = $1 AND f.entity_type = $2 AND f.entity_id = $3 AND f.collection = $4
        ORDER BY f.created_at, f.id`,
      [tenantId, entityType, entityId, collection],
    );
  }

  /** Busca (y bloquea) un archivo verificando que pertenezca a esa entidad y tenant. */
  async lockOwned(
    tx: EntityManager,
    tenantId: string,
    entityType: string,
    entityId: string,
    fileId: string,
  ): Promise<FileRow | null> {
    const [row] = await tx.query(
      `SELECT ${COLUMNS} FROM files f
        WHERE f.id = $1 AND f.tenant_id = $2 AND f.entity_type = $3 AND f.entity_id = $4
        FOR UPDATE`,
      [fileId, tenantId, entityType, entityId],
    );
    return row ?? null;
  }

  async updateMetadata(tx: EntityManager, fileId: string, metadata: FileMetadata): Promise<void> {
    await tx.query(`UPDATE files SET metadata = $2 WHERE id = $1`, [fileId, JSON.stringify(metadata)]);
  }

  async remove(tx: EntityManager, fileId: string): Promise<void> {
    await tx.query(`DELETE FROM files WHERE id = $1`, [fileId]);
  }

  /** Para la entrega pública: la firma de la URL ya acredita el acceso. */
  async findForDelivery(
    db: EntityManager,
    fileId: string,
  ): Promise<Pick<FileRow, 'storageKey' | 'mimeType' | 'fileName'> | null> {
    const [row] = await db.query(
      `SELECT f.storage_key AS "storageKey", f.mime_type AS "mimeType", f.file_name AS "fileName"
         FROM files f WHERE f.id = $1`,
      [fileId],
    );
    return row ?? null;
  }
}
