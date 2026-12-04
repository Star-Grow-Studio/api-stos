import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AccessService } from '../access-control/access.service';
import { PLAN_ASSIGNABLE_MODULE_CODES } from '../access-control/catalog';
import { AuditService } from '../audit/audit.service';
import { SetModulePlansDto } from './dto';

interface ModuleRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
}

interface PermissionRow {
  moduleId: string;
  code: string;
  name: string;
  type: 'module_access' | 'action';
  scope: 'platform' | 'tenant';
}

interface ModulePlanRow {
  moduleId: string;
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface PlatformModuleCatalogItem {
  code: string;
  name: string;
  description: string | null;
  scope: 'platform' | 'tenant';
  assignable: boolean;
  plans: Array<{ id: string; code: string; name: string; isActive: boolean }>;
  permissions: Array<{ code: string; name: string; type: 'module_access' | 'action' }>;
}

/**
 * Servicio dedicado al catálogo de módulos de plataforma y su disponibilidad por plan.
 * Ejecuta consultas planas en paralelo sin subconsultas N+1 y mutaciones set-based.
 */
@Injectable()
export class PlatformModulesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  listAssignable(): Promise<Array<{ code: string; name: string; description: string | null }>> {
    return this.dataSource.query(
      `SELECT code, name, description
         FROM modules
        WHERE is_active AND code = ANY($1)
        ORDER BY name`,
      [[...PLAN_ASSIGNABLE_MODULE_CODES]],
    );
  }

  async listCatalog(): Promise<PlatformModuleCatalogItem[]> {
    const [modules, permissions, planLinks] = await Promise.all([
      this.dataSource.query<ModuleRow[]>(
        `SELECT id, code, name, description
           FROM modules
          WHERE is_active
          ORDER BY name ASC`,
      ),
      this.dataSource.query<PermissionRow[]>(
        `SELECT module_id AS "moduleId", code, name, type, scope
           FROM permissions
          WHERE is_active
          ORDER BY type DESC, code ASC`,
      ),
      this.dataSource.query<ModulePlanRow[]>(
        `SELECT pm.module_id AS "moduleId", p.id, p.code, p.name, p.is_active AS "isActive"
           FROM plan_modules pm
           JOIN plans p ON p.id = pm.plan_id
          ORDER BY p.name ASC`,
      ),
    ]);

    const permsByModule = new Map<string, PermissionRow[]>();
    for (const row of permissions) {
      const list = permsByModule.get(row.moduleId) ?? [];
      list.push(row);
      permsByModule.set(row.moduleId, list);
    }

    const plansByModule = new Map<string, ModulePlanRow[]>();
    for (const row of planLinks) {
      const list = plansByModule.get(row.moduleId) ?? [];
      list.push(row);
      plansByModule.set(row.moduleId, list);
    }

    const assignableSet = new Set(PLAN_ASSIGNABLE_MODULE_CODES);

    return modules.map((mod) => {
      const modPerms = permsByModule.get(mod.id) ?? [];
      const modPlans = plansByModule.get(mod.id) ?? [];
      const scope = modPerms[0]?.scope ?? (mod.code === 'platform' ? 'platform' : 'tenant');

      return {
        code: mod.code,
        name: mod.name,
        description: mod.description,
        scope,
        assignable: assignableSet.has(mod.code),
        plans: modPlans.map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          isActive: p.isActive,
        })),
        permissions: modPerms.map((p) => ({
          code: p.code,
          name: p.name,
          type: p.type,
        })),
      };
    });
  }

  async setPlans(
    rawCode: string,
    dto: SetModulePlansDto,
    actor: AuthUser,
    ip: string | null,
  ): Promise<PlatformModuleCatalogItem> {
    const code = rawCode.trim().toLowerCase();
    if (!PLAN_ASSIGNABLE_MODULE_CODES.includes(code)) {
      throw new BadRequestException(`El módulo "${code}" no es asignable a planes.`);
    }

    const planIds = dto.planIds;

    await this.dataSource.transaction(async (tx) => {
      const [mod] = await tx.query<{ id: string }[]>(
        `SELECT id FROM modules WHERE code = $1 AND is_active`,
        [code],
      );
      if (!mod) {
        throw new NotFoundException(`Módulo "${code}" no encontrado o inactivo`);
      }

      if (planIds.length > 0) {
        const foundPlans: { id: string }[] = await tx.query(
          `SELECT id FROM plans WHERE id = ANY($1::uuid[]) FOR UPDATE`,
          [planIds],
        );
        if (foundPlans.length !== planIds.length) {
          throw new BadRequestException('Uno o más planes seleccionados no existen.');
        }
      }

      const currentRows: { planId: string }[] = await tx.query(
        `SELECT plan_id AS "planId" FROM plan_modules WHERE module_id = $1 FOR UPDATE`,
        [mod.id],
      );
      const beforeIds = currentRows.map((row) => row.planId);
      const removedIds = beforeIds.filter((id) => !planIds.includes(id));
      const addedIds = planIds.filter((id) => !beforeIds.includes(id));

      if (removedIds.length > 0 && !dto.confirmRemoval) {
        const affectedPlans: { id: string; name: string; tenantsCount: number }[] = await tx.query(
          `SELECT p.id, p.name, count(t.id)::int AS "tenantsCount"
             FROM plans p
             JOIN tenants t ON t.plan_id = p.id AND t.status <> 'cancelled'
            WHERE p.id = ANY($1::uuid[])
            GROUP BY p.id, p.name
           HAVING count(t.id) > 0`,
          [removedIds],
        );

        if (affectedPlans.length > 0) {
          const totalTenants = affectedPlans.reduce((sum, item) => sum + item.tenantsCount, 0);
          throw new ConflictException({
            message: `Retirar el módulo afectará de inmediato a ${totalTenants} empresa(s). Reenvía con confirmRemoval: true.`,
            affectedPlans,
            affectedTenants: totalTenants,
          });
        }
      }

      if (planIds.length === 0) {
        await tx.query(`DELETE FROM plan_modules WHERE module_id = $1`, [mod.id]);
      } else {
        await tx.query(
          `DELETE FROM plan_modules WHERE module_id = $1 AND NOT (plan_id = ANY($2::uuid[]))`,
          [mod.id, planIds],
        );
        await tx.query(
          `INSERT INTO plan_modules (plan_id, module_id)
           SELECT unnest($1::uuid[]), $2
           ON CONFLICT DO NOTHING`,
          [planIds, mod.id],
        );
      }

      await this.audit.log(
        {
          action: 'module.plans_updated',
          actorId: actor.userId,
          entityType: 'module',
          entityId: mod.id,
          ip,
          metadata: { code, addedPlanIds: addedIds, removedPlanIds: removedIds },
        },
        tx,
      );
    });

    this.access.invalidateAll();
    const catalog = await this.listCatalog();
    const updated = catalog.find((item) => item.code === code);
    if (!updated) {
      throw new NotFoundException(`Módulo "${code}" no encontrado`);
    }

    return updated;
  }
}
