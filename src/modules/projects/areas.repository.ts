import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AREA_FILE_TARGET, AREA_IMAGE } from './area-image.target';

export interface AreaRow {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** Fotos asignadas directamente a esta área (no suma las de sus subáreas). */
  photosCount: number;
  /** Archivo con la imagen que identifica el área, si tiene. */
  imageId: string | null;
}

const VIEW_COLUMNS = `a.id, a.project_id AS "projectId", a.parent_id AS "parentId", a.name, a.description,
  a.created_at AS "createdAt", a.updated_at AS "updatedAt",
  (SELECT count(*)::int FROM files f
    WHERE f.tenant_id = a.tenant_id AND f.entity_type = 'project' AND f.entity_id = a.project_id
      AND f.metadata->>'areaId' = a.id::text) AS "photosCount",
  (SELECT f.id FROM files f
    WHERE f.tenant_id = a.tenant_id AND f.entity_type = '${AREA_FILE_TARGET.entityType}' AND f.entity_id = a.id
      AND f.collection = '${AREA_IMAGE}' LIMIT 1) AS "imageId"`;

type Db = DataSource | EntityManager;

/** SQL de áreas. Toda consulta filtra por tenant y proyecto. */
@Injectable()
export class AreasRepository {
  constructor(private readonly dataSource: DataSource) {}

  list(tenantId: string, projectId: string): Promise<AreaRow[]> {
    return this.dataSource.query(
      `SELECT ${VIEW_COLUMNS} FROM areas a
        WHERE a.tenant_id = $1 AND a.project_id = $2
        ORDER BY a.created_at, a.id`,
      [tenantId, projectId],
    );
  }

  async findById(
    tenantId: string,
    projectId: string,
    id: string,
    db: Db = this.dataSource,
  ): Promise<AreaRow | null> {
    const [area] = await db.query(
      `SELECT ${VIEW_COLUMNS} FROM areas a WHERE a.id = $1 AND a.tenant_id = $2 AND a.project_id = $3`,
      [id, tenantId, projectId],
    );
    return area ?? null;
  }

  async insert(
    tx: EntityManager,
    tenantId: string,
    projectId: string,
    area: { name: string; description: string | null; parentId: string | null },
  ): Promise<string> {
    const [row] = await tx.query(
      `INSERT INTO areas (tenant_id, project_id, parent_id, name, description)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, projectId, area.parentId, area.name, area.description],
    );
    return row.id as string;
  }

  async update(tx: EntityManager, id: string, name: string, description: string | null): Promise<void> {
    await tx.query(`UPDATE areas SET name = $2, description = $3, updated_at = now() WHERE id = $1`, [
      id,
      name,
      description,
    ]);
  }

  async countChildren(tx: EntityManager, id: string): Promise<number> {
    const [{ total }] = await tx.query(`SELECT count(*)::int AS total FROM areas WHERE parent_id = $1`, [id]);
    return total as number;
  }

  /** Las fotos del área no se borran: quedan como fotos generales del proyecto. */
  async unlinkPhotos(tx: EntityManager, tenantId: string, projectId: string, areaId: string): Promise<void> {
    await tx.query(
      `UPDATE files SET metadata = metadata - 'areaId'
        WHERE tenant_id = $1 AND entity_type = 'project' AND entity_id = $2 AND metadata->>'areaId' = $3`,
      [tenantId, projectId, areaId],
    );
  }

  async remove(tx: EntityManager, id: string): Promise<void> {
    await tx.query(`DELETE FROM areas WHERE id = $1`, [id]);
  }
}
