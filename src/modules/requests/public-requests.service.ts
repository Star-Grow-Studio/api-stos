import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import { FilesService } from '../files/files.service';
import type { UploadedFileLike } from '../files/files.types';
import { detectImageMime } from '../files/image-sniffer';
import { PushService } from '../assignments/push.service';
import { MailService } from '../mail/mail.service';
import { attachmentScope } from './attachments';
import type { CreateRequestDto } from './dto';
import { PortalsService } from './portals.service';
import { RequestEvents } from './request-events.service';

const CODE_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;
/** Sin 0/O ni 1/I para poder dictarlo. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Operaciones anónimas del portal. Nada de aquí expone contactos ni notas internas. */
@Injectable()
export class PublicRequestsService {
  private readonly logger = new Logger(PublicRequestsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly portals: PortalsService,
    private readonly files: FilesService,
    private readonly mail: MailService,
    private readonly events: RequestEvents,
    private readonly push: PushService,
  ) {}

  async portal(slug: string) {
    const { tenantId: _tenant, projectId: _project, projectCode: _code, ...portal } =
      await this.portals.published(slug);
    return { ...portal, categories: portal.categories.filter((c) => c.isEnabled) };
  }

  async create(slug: string, dto: CreateRequestDto, files: readonly UploadedFileLike[], ip: string | null) {
    const portal = await this.portals.receiving(slug, dto.category);
    if (!dto.requesterEmail && !dto.requesterPhone) {
      throw new BadRequestException('Indica un correo o un teléfono de contacto');
    }
    // Antes de crear nada: un adjunto inválido no debe dejar una solicitud a medias.
    if (files.some((file) => !detectImageMime(file.buffer))) {
      throw new BadRequestException('Los adjuntos deben ser imágenes');
    }

    // El radicado también sirve para consultar, por eso no es consecutivo.
    const suffix = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const code = `NOV-${portal.projectCode.toUpperCase()}-${suffix}`;
    const token = randomBytes(24).toString('hex');
    const id = randomUUID();
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO requests (id, tenant_id, project_id, code, tracking_token, requester_name, requester_email,
                               requester_phone, space_location, category, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, portal.tenantId, portal.projectId, code, token, dto.requesterName, dto.requesterEmail ?? null,
         dto.requesterPhone || null, dto.spaceLocation, dto.category, dto.description],
      );
      await tx.query(
        `INSERT INTO request_activities (request_id, type, content, metadata) VALUES ($1, 'status_change', $2, $3)`,
        [id, 'Solicitud radicada desde el portal público.', JSON.stringify({ newStatus: 'RECEIVED' })],
      );
    });

    if (files.length) {
      try {
        await this.files.upload(attachmentScope(portal.tenantId, id), files, {}, { userId: null }, ip);
      } catch (error) {
        await this.dataSource.query(`DELETE FROM requests WHERE id = $1`, [id]);
        throw error;
      }
    }
    // Con los adjuntos ya guardados.
    this.events.publish({ tenantId: portal.tenantId, requestId: id, userIds: [], isPublic: true });
    void this.announce(portal.tenantId, id, portal.projectName, dto.description);
    return { radicado: code, trackingToken: token };
  }

  /** Avisa a quienes gestionan novedades. */
  private async announce(tenantId: string, id: string, projectName: string, description: string) {
    try {
      const rows: { id: string }[] = await this.dataSource.query(
        `SELECT tu.user_id AS id FROM tenant_users tu
           JOIN roles r ON r.id = tu.role_id AND r.code IN ('tenant_admin', 'team_lead')
          WHERE tu.tenant_id = $1 AND tu.status = 'active'`,
        [tenantId],
      );
      const message = {
        category: 'requests' as const,
        title: `Nueva novedad en ${projectName}`,
        body: description.slice(0, 120),
        url: `/app/requests/${id}`,
      };
      await Promise.all(rows.map((row) => this.push.send(row.id, tenantId, message)));
    } catch (error) {
      this.logger.warn(`No se avisó la novedad: ${(error as Error).message}`);
    }
  }

  /** Responde igual exista o no el correo, para no revelar quién ha escrito. */
  async requestCode(slug: string, email: string) {
    const portal = await this.portals.published(slug);
    const code = String(randomInt(100_000, 1_000_000));
    const rows: unknown[] = await this.dataSource.query(
      `INSERT INTO request_lookup_codes (project_id, email, code_hash, expires_at)
       SELECT $1::uuid, $2::varchar, $3, now() + make_interval(mins => $4)
        WHERE EXISTS (SELECT 1 FROM requests WHERE project_id = $1 AND requester_email = $2)
       ON CONFLICT (project_id, email) DO UPDATE
          SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, sent_at = now(), attempts = 0
        WHERE request_lookup_codes.sent_at < now() - interval '1 minute'
       RETURNING email`,
      [portal.projectId, email, hash(code), CODE_TTL_MINUTES],
    );
    if (rows.length) {
      // Sin esperar: el tiempo de respuesta tampoco debe delatar si el correo existe.
      void this.mail
        .sendRequestLookupCode(email, portal.projectName, code, CODE_TTL_MINUTES)
        .catch((error: unknown) => this.logger.error('No se envió el código de consulta', error));
    }
    return { message: 'Si ese correo tiene solicitudes, te enviamos un código.' };
  }

  async verifyCode(slug: string, email: string, code: string) {
    const portal = await this.portals.published(slug);
    const key = [portal.projectId, email];
    // Contar el intento antes de comparar evita probar en paralelo.
    const [rows] = await this.dataSource.query(
      `UPDATE request_lookup_codes SET attempts = attempts + 1
        WHERE project_id = $1 AND email = $2 AND expires_at > now() AND attempts < ${MAX_ATTEMPTS}
       RETURNING code_hash AS "codeHash"`,
      key,
    );
    const valid = rows[0] && timingSafeEqual(Buffer.from(rows[0].codeHash), Buffer.from(hash(code)));
    if (!valid) throw new BadRequestException('El código es incorrecto o ya venció');
    await this.dataSource.query(`DELETE FROM request_lookup_codes WHERE project_id = $1 AND email = $2`, key);

    return this.dataSource.query(
      `SELECT r.id, r.code AS radicado, r.category, r.description, r.space_location AS "spaceLocation", r.status,
              r.created_at AS "createdAt", r.updated_at AS "updatedAt", r.resolved_at AS "resolvedAt",
              r.resolution_description AS "resolutionDescription", r.tracking_token AS "privateTrackingToken",
              (SELECT count(*)::int FROM request_activities a
                WHERE a.request_id = r.id AND a.type = 'public_response') AS "publicRepliesCount",
              (SELECT a.content FROM request_activities a
                WHERE a.request_id = r.id AND a.type = 'public_response'
                ORDER BY a.created_at DESC LIMIT 1) AS "latestPublicReply"
         FROM requests r WHERE r.project_id = $1 AND r.requester_email = $2
        ORDER BY r.created_at DESC LIMIT 50`,
      key,
    );
  }

  async watch(query: string) {
    const [request] = await this.dataSource.query(
      `SELECT id FROM requests WHERE tracking_token = $1 OR code = upper($1)`,
      [query],
    );
    if (!request) throw new NotFoundException('No encontramos una solicitud con ese código');
    return this.events.watchPublic(request.id);
  }

  async track(query: string) {
    const [request] = await this.dataSource.query(
      `SELECT r.id, r.tenant_id AS "tenantId", r.code AS radicado, p.name AS "projectName",
              r.requester_name AS "requesterName", r.space_location AS "spaceLocation", r.category, r.description,
              r.status, r.created_at AS "createdAt", r.resolved_at AS "resolvedAt",
              r.resolution_description AS "resolutionDescription"
         FROM requests r JOIN projects p ON p.id = r.project_id AND p.archived_at IS NULL
        WHERE r.tracking_token = $1 OR r.code = upper($1)`,
      [query],
    );
    if (!request) throw new NotFoundException('No encontramos una solicitud con ese código');
    const { id, tenantId, ...data } = request;

    // Solo respuestas públicas y cambios de estado; los comentarios internos del cambio no salen.
    const activities = await this.dataSource.query(
      `SELECT a.id, a.type, a.created_at AS "createdAt", a.metadata->>'newStatus' AS "newStatus",
              CASE WHEN a.type = 'public_response' OR a.metadata->>'newStatus' IN ('RECEIVED', 'RESOLVED', 'REJECTED')
                   THEN a.content ELSE 'El estado de la solicitud fue actualizado.' END AS content,
              CASE WHEN a.type = 'public_response' THEN trim(concat(u.first_name, ' ', u.last_name))
                   ELSE 'Equipo de Operaciones' END AS "authorName"
         FROM request_activities a LEFT JOIN users u ON u.id = a.author_id
        WHERE a.request_id = $1 AND a.type IN ('public_response', 'status_change')
        ORDER BY a.created_at DESC`,
      [id],
    );
    const attachments = await this.files.list(attachmentScope(tenantId, id));
    return {
      request: {
        ...data,
        attachments: attachments.map((f) => ({
          id: f.id, name: f.fileName, mimeType: f.mimeType, sizeBytes: f.sizeBytes, url: f.url,
        })),
      },
      publicActivities: activities,
    };
  }
}
