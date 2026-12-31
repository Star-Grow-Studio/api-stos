import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnsupportedMediaTypeException,
  BadRequestException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuditService } from '../audit/audit.service';
import { FileUrlSigner } from './file-url-signer';
import { FilesRepository, type FileRow } from './files.repository';
import type { FileMetadata, FileTarget, FileView, UploadedFileLike } from './files.types';
import { detectImageMime, IMAGE_EXTENSIONS, type ImageMime } from './image-sniffer';
import { FileStorage } from './storage/file-storage';

const MAX_FILE_NAME = 255;

interface Scope {
  tenantId: string;
  target: FileTarget;
  entityId: string;
  collection: string;
}

/**
 * Casos de uso de archivos, comunes a cualquier entidad. Cada recurso (proyectos,
 * asignaciones…) declara su `FileTarget` y delega aquí; los permisos se aplican en su controlador.
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: FilesRepository,
    private readonly storage: FileStorage,
    private readonly signer: FileUrlSigner,
    private readonly audit: AuditService,
  ) {}

  async list(scope: Scope): Promise<FileView[]> {
    await this.assertEntity(scope, false);
    const rows = await this.repository.list(
      this.dataSource.manager,
      scope.tenantId,
      scope.target.entityType,
      scope.entityId,
      scope.collection,
    );
    return rows.map((row) => this.toView(row));
  }

  async upload(
    scope: Scope,
    files: readonly UploadedFileLike[],
    metadata: FileMetadata,
    /** `userId` nulo: carga anónima desde un portal público. */
    actor: { userId: string | null },
    ip: string | null,
    /** Se ejecuta en la misma transacción, con la carga ya admitida y antes de guardarla. */
    beforeSave?: (tx: EntityManager) => Promise<void>,
  ): Promise<FileView[]> {
    const rules = this.rulesOf(scope);
    if (files.length === 0) throw new BadRequestException('Adjunta al menos un archivo');

    // Se valida el contenido antes de tocar el almacenamiento.
    const prepared = files.map((file) => {
      if (file.size > rules.maxBytes) {
        throw new PayloadTooLargeException(`"${cleanName(file.originalname)}" supera el máximo permitido`);
      }
      const mime = detectImageMime(file.buffer);
      if (!mime || !rules.mimeTypes.includes(mime)) {
        throw new UnsupportedMediaTypeException(
          `"${cleanName(file.originalname)}" no es un formato admitido (${rules.mimeTypes.join(', ')})`,
        );
      }
      const id = randomUUID();
      return { file, mime, id, storageKey: storageKeyOf(scope, id, mime) };
    });
    const totalBytes = prepared.reduce((sum, p) => sum + p.file.size, 0);

    const stored: string[] = [];
    try {
      for (const p of prepared) {
        await this.storage.put(p.storageKey, p.file.buffer);
        stored.push(p.storageKey);
      }

      const rows = await this.dataSource.transaction(async (tx) => {
        const tenant = await this.repository.lockTenantStorage(tx, scope.tenantId);
        if (!tenant || tenant.status !== 'active') throw new ForbiddenException('El tenant no está activo');
        await this.assertEntity(scope, true, tx);
        await beforeSave?.(tx);

        const current = await this.repository.count(
          tx, scope.tenantId, scope.target.entityType, scope.entityId, scope.collection,
        );
        if (current + prepared.length > rules.maxFiles) {
          throw new ConflictException(`Se alcanzó el máximo de ${rules.maxFiles} archivos`);
        }
        if ((await this.repository.usedBytes(tx, scope.tenantId)) + totalBytes > tenant.limitBytes) {
          throw new ConflictException('Se alcanzó el límite de almacenamiento de este plan');
        }

        const inserted: FileRow[] = [];
        for (const p of prepared) {
          inserted.push(
            await this.repository.insert(tx, scope.tenantId, scope.target.entityType, scope.entityId, {
              id: p.id,
              collection: scope.collection,
              uploadedBy: actor.userId,
              storageKey: p.storageKey,
              fileName: cleanName(p.file.originalname),
              mimeType: p.mime,
              sizeBytes: p.file.size,
              metadata,
            }),
          );
        }
        await this.audit.log(
          {
            action: 'file.uploaded',
            actorId: actor.userId,
            tenantId: scope.tenantId,
            entityType: scope.target.entityType,
            entityId: scope.entityId,
            ip,
            metadata: { collection: scope.collection, files: inserted.map((r) => r.id), bytes: totalBytes },
          },
          tx,
        );
        return inserted;
      });
      return rows.map((row) => this.toView(row));
    } catch (error) {
      // La fila no se confirmó: no deben quedar archivos huérfanos.
      await Promise.all(stored.map((key) => this.discard(key)));
      throw error;
    }
  }

  /** Para colecciones de un solo archivo: guarda el nuevo y borra el anterior. */
  async replace(
    scope: Scope,
    file: UploadedFileLike,
    actor: { userId: string | null },
    ip: string | null,
  ): Promise<FileView> {
    let cleanup = async () => {};
    const [view] = await this.upload(scope, [file], {}, actor, ip, async (tx) => {
      cleanup = await this.clear(scope, tx);
    });
    await cleanup();
    return view;
  }

  /**
   * Quita las filas de la colección dentro de `tx`. Devuelve la función que borra los archivos
   * del almacenamiento: llamarla solo con la transacción ya confirmada.
   */
  async clear(scope: Scope, tx: EntityManager): Promise<() => Promise<void>> {
    const rows = await this.repository.list(
      tx, scope.tenantId, scope.target.entityType, scope.entityId, scope.collection,
    );
    for (const row of rows) await this.repository.remove(tx, row.id);
    return async () => {
      await Promise.all(rows.map((row) => this.discard(row.storageKey)));
    };
  }

  /** URL firmada de un archivo cuyo acceso ya se comprobó. */
  urlOf(fileId: string): string {
    return this.signer.sign(fileId);
  }

  async updateMetadata(
    scope: Scope,
    fileId: string,
    patch: Record<string, string | null | undefined>,
    actor: AuthUser,
    ip: string | null,
  ): Promise<FileView> {
    const row = await this.dataSource.transaction(async (tx) => {
      const current = await this.repository.lockOwned(
        tx, scope.tenantId, scope.target.entityType, scope.entityId, fileId,
      );
      if (!current) throw new NotFoundException('Archivo no encontrado');

      const next: FileMetadata = { ...current.metadata };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        if (value === null || value.trim() === '') delete next[key];
        else next[key] = value.trim();
      }
      await this.repository.updateMetadata(tx, fileId, next);
      await this.audit.log(
        {
          action: 'file.updated',
          actorId: actor.userId,
          tenantId: scope.tenantId,
          entityType: scope.target.entityType,
          entityId: scope.entityId,
          ip,
          metadata: { file: fileId },
        },
        tx,
      );
      return { ...current, metadata: next };
    });
    return this.toView(row);
  }

  async remove(scope: Scope, fileId: string, actor: AuthUser, ip: string | null): Promise<void> {
    const removed = await this.dataSource.transaction(async (tx) => {
      const current = await this.repository.lockOwned(
        tx, scope.tenantId, scope.target.entityType, scope.entityId, fileId,
      );
      if (!current) throw new NotFoundException('Archivo no encontrado');
      await this.repository.remove(tx, fileId);
      await this.audit.log(
        {
          action: 'file.deleted',
          actorId: actor.userId,
          tenantId: scope.tenantId,
          entityType: scope.target.entityType,
          entityId: scope.entityId,
          ip,
          metadata: { file: fileId, fileName: current.fileName },
        },
        tx,
      );
      return current;
    });
    // Primero la fila y luego el archivo: lo peor que puede pasar es un archivo sin fila
    // (se puede limpiar), nunca una fila que apunte a un archivo inexistente.
    await this.discard(removed.storageKey);
  }

  /** Entrega pública: la firma de la URL ya acreditó el acceso. */
  async open(fileId: string): Promise<{ data: Buffer; mimeType: string; fileName: string }> {
    const found = await this.repository.findForDelivery(this.dataSource.manager, fileId);
    if (!found) throw new NotFoundException('Archivo no encontrado');
    try {
      return { data: await this.storage.read(found.storageKey), mimeType: found.mimeType, fileName: found.fileName };
    } catch {
      throw new NotFoundException('Archivo no encontrado');
    }
  }

  private rulesOf(scope: Scope) {
    const rules = scope.target.collections[scope.collection];
    if (!rules) throw new BadRequestException(`Colección desconocida: ${scope.collection}`);
    return rules;
  }

  private async assertEntity(scope: Scope, forWrite: boolean, tx = this.dataSource.manager) {
    this.rulesOf(scope);
    if (!(await this.repository.entityExists(tx, scope.target, scope.tenantId, scope.entityId, forWrite))) {
      throw new NotFoundException(scope.target.notFoundMessage);
    }
  }

  private async discard(key: string): Promise<void> {
    try {
      await this.storage.remove(key);
    } catch (error) {
      this.logger.warn(`No se pudo borrar el archivo ${key}: ${(error as Error).message}`);
    }
  }

  private toView(row: FileRow): FileView {
    const { storageKey: _storageKey, ...view } = row;
    return { ...view, url: this.signer.sign(row.id) };
  }
}

/** Clave generada por el servidor: el cliente no decide ni el nombre ni la ruta. */
function storageKeyOf(scope: Scope, id: string, mime: ImageMime): string {
  return `tenant/${scope.tenantId}/${scope.target.entityType}/${scope.entityId}/${id}.${IMAGE_EXTENSIONS[mime]}`;
}

/** multer decodifica el nombre como latin1; se recupera el UTF-8 y se quita cualquier ruta. */
function cleanName(raw: string): string {
  const name = Buffer.from(raw, 'latin1').toString('utf8').split(/[\\/]/).pop()?.trim() ?? '';
  return (name || 'archivo').slice(0, MAX_FILE_NAME);
}
