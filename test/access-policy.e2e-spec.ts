import { INestApplication } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { AppModule } from '../src/app.module';
import { AUTH_ONLY, IS_PUBLIC } from '../src/common/auth/decorators';
import { ANY_PERMISSIONS_KEY, PERMISSIONS_KEY } from '../src/modules/access-control/decorators';

/**
 * Toda función de la API declara el permiso que exige. Las que no exigen ninguno están escritas aquí:
 * agregar otra obliga a decidirlo, porque la prueba falla hasta que se anote.
 */
const OPEN = [
  'PublicTenantsController.config',
  'AuthController.login', 'AuthController.loginWithCode', 'AuthController.refresh',
  'PasswordController.forgot', 'PasswordController.reset',
  'InvitationsAuthController.preview', 'InvitationsAuthController.opened', 'InvitationsAuthController.accept',
  'FilesController.content',
  'PublicRequestsController.portal', 'PublicRequestsController.create', 'PublicRequestsController.requestCode',
  'PublicRequestsController.verify', 'PublicRequestsController.watch', 'PublicRequestsController.observe',
  'PublicRequestsController.track',
];
/** Cuenta propia, avisos y panel: basta con haber iniciado sesión. */
const SIGNED_IN = [
  'MeController.me', 'MeController.update', 'MeController.preferences', 'MeController.savePreferences',
  'MeController.myAccess',
  'AuthController.selectContext', 'AuthController.logout', 'AuthController.contexts',
  'SecurityController.sessionsList', 'SecurityController.revokeOthers', 'SecurityController.revoke',
  'SecurityController.status', 'SecurityController.setup', 'SecurityController.enable', 'SecurityController.disable',
  'PasswordController.change', 'InvitationsAuthController.claim',
  'PushController.publicKey', 'PushController.subscribe', 'PushController.unsubscribe',
  'NotificationsController.counter', 'NotificationsController.list', 'NotificationsController.markAsRead',
  'NotificationsController.markAllAsRead',
  'DashboardController.overview',
];
/** Ejemplo que deja el permiso sin declarar a propósito. */
const EXAMPLE = 'DemoController.noPolicy';

describe('Política de acceso (e2e)', () => {
  let app: INestApplication;
  const policies: Record<'open' | 'signedIn' | 'missing', string[]> = { open: [], signedIn: [], missing: [] };
  let checked = 0;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    const reflector = app.get(Reflector);
    const scanner = new MetadataScanner();
    for (const module of app.get(ModulesContainer).values()) {
      for (const { metatype } of module.controllers.values()) {
        if (typeof metatype !== 'function') continue;
        for (const method of scanner.getAllMethodNames(metatype.prototype)) {
          const handler = metatype.prototype[method];
          if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
          const get = (key: string) => reflector.getAllAndOverride<unknown>(key, [handler, metatype as never]);
          const name = `${metatype.name}.${method}`;
          if (get(IS_PUBLIC)) policies.open.push(name);
          else if ([PERMISSIONS_KEY, ANY_PERMISSIONS_KEY].some((key) => (get(key) as string[] | undefined)?.length)) checked++;
          else if (get(AUTH_ONLY)) policies.signedIn.push(name);
          else policies.missing.push(name);
        }
      }
    }
  });

  afterAll(() => app.close());

  it('ninguna función queda sin permiso declarado', () => {
    expect(checked).toBeGreaterThan(50);
    expect(policies.missing.filter((name) => name !== EXAMPLE)).toEqual([]);
  });

  it('las que no exigen permiso son solo las anotadas', () => {
    expect(policies.open.sort()).toEqual([...OPEN].sort());
    expect(policies.signedIn.sort()).toEqual([...SIGNED_IN].sort());
  });
});
