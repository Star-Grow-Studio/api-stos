import { Controller, Get, Param } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/auth/decorators';
import { TenantsAdminService } from './tenants-admin.service';

/**
 * Configuración pública del tenant: la pide el frontend antes de iniciar sesión
 * para aplicar la marca y saber qué módulos mostrar. Sin sesión, con límite por IP.
 */
@Public()
@Controller('tenants')
export class PublicTenantsController {
  constructor(private readonly tenants: TenantsAdminService) {}

  @Get(':slug/config')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  config(@Param('slug') slug: string) {
    return this.tenants.publicConfig(slug);
  }
}
