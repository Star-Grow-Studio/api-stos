# Guía del backend: flujo y lógica del sistema

Documento para el desarrollador fullstack. Explica **cómo funciona el backend hasta hoy**, por qué se diseñó así y cómo extenderlo sin romper sus garantías.

> Complementa la *Guía para el desarrollador frontend* (contratos y uso desde Angular). Este documento se centra en lo que ocurre **dentro** del backend.

---

## 1. Qué es el sistema

Una plataforma **SaaS multitenant**: varias empresas (tenants) comparten la misma aplicación y la misma base de datos, con sus datos aislados. Tiene dos áreas:

- **Plataforma**: la operan los administradores del sistema. Crean planes, tenants y supervisan la auditoría.
- **Tenant**: cada empresa cliente. Sus usuarios ven solo los módulos que su **plan** incluye y solo las acciones que sus **grupos de permisos** permiten.

### Principios que gobiernan todo el diseño

1. **El backend es la única autoridad.** El frontend oculta botones por comodidad; la seguridad la aplica cada endpoint.
2. **Denegar por defecto.** Un endpoint sin política de acceso declarada responde 403.
3. **El código manda sobre módulos, permisos y roles de plataforma.** Se definen en archivos del repositorio y se sincronizan a la BD al arrancar. Lo que sí configura cada empresa desde una pantalla son sus **grupos de permisos**.
4. **Lo comercial vive en la BD.** Planes, qué módulos incluye cada plan y qué plan tiene cada tenant se administran desde el panel de plataforma, sin desplegar.
5. **El tenant sale solo del token.** Nunca del body, de la URL ni de un header.
6. **Todo cambio sensible deja auditoría** en la misma transacción que el cambio.
7. **Nada se borra, se desactiva.** Planes, roles, permisos, módulos, miembros y tenants. Excepción: un grupo de permisos vacío sí se elimina.

---

## 2. Stack y arquitectura

| Capa | Tecnología |
|---|---|
| Backend | NestJS (TypeScript estricto) |
| Base de datos | PostgreSQL 16 |
| ORM / SQL | TypeORM para entidades y migraciones; SQL parametrizado para consultas complejas |
| Autenticación | JWT HS256 de 15 min + refresh token opaco rotativo (30 días), contraseñas con argon2 |
| Correo | Nodemailer (driver `console` en desarrollo, `smtp` en producción) |
| Seguridad HTTP | helmet, CORS restringido, throttler (100 peticiones/min global, más estricto en rutas sensibles) |
| Frontend | Angular (repositorio aparte) |

### Monolito modular

Una sola aplicación NestJS con módulos bien separados. **No son microservicios**, a propósito: menos infraestructura, transacciones reales entre módulos y un modelo de datos que aún cambia mucho. Cada módulo se podrá extraer después si hace falta.

```
src/
  main.ts                      prefijo /api, ValidationPipe, helmet, CORS, trust proxy
  app.module.ts                guards globales (orden importa)
  config/env.validation.ts     la app no arranca si falta una variable
  common/
    auth/                      AuthUser, decoradores (@Public, @AuthOnly, @CurrentUser...), tenantOf()
    security/password-policy.ts
    http/client-ip.decorator.ts
    pagination.dto.ts
    db-utils.ts                WhereBuilder, escapeLike, isUniqueViolation
  database/
    data-source.ts             compartido por la app y el CLI de migraciones
    migrations/
    seed.ts                    datos de desarrollo
  modules/
    access-control/            catálogo, sync, permisos efectivos, guards
    auth/                      login, sesiones, contraseñas/OTP, aceptación de invitaciones
    users/                     usuarios y administradores de plataforma
    tenants/                   tenants + administración desde plataforma
    plans/                     planes y plan_modules
    members/                   usuarios del tenant e invitaciones
    audit/                     registro de auditoría
    mail/                      envío de correo
  demo/demo.controller.ts      TEMPORAL: endpoints de prueba, borrar al haber módulos reales
```

### Reglas entre módulos

- Cada módulo es dueño de sus tablas. Entre módulos **no hay relaciones ORM**: se guardan ids y se consulta con servicios o SQL de solo lectura.
- Excepción deliberada: `AccessService` cruza roles, planes y membresías con SQL de lectura, porque calcular permisos efectivos lo exige.
- Dependencias sin ciclos: `tenants → members`, `auth → members`; `members` no importa `auth` ni `tenants`.

---

## 3. Puesta en marcha local

```bash
docker compose up -d          # PostgreSQL
cp .env.example .env          # y completa los secretos
npm install
npm run migration:run         # crea el esquema
npm run start:dev             # una vez: el sync crea módulos, permisos y roles
npm run seed                  # datos de prueba (solo desarrollo)
```

Comandos útiles: `npm run migration:show`, `npm run migration:revert`. **Nunca `synchronize: true`**: el esquema solo cambia con migraciones.

### Usuarios de prueba

Contraseña de todos: `Dev12345!`. Plan `starter`: incluye **Ventas**, no Inventario.

| Email | Contextos | Rol de plataforma o grupo |
|---|---|---|
| `admin@platform.local` | plataforma + tenant demo | `super_admin` y Administradores |
| `admin@demo.local` | tenant demo | Administradores |
| `employee@demo.local` | tenant demo | Colaboradores |
| `owner@demo.local` | tenant demo | Responsables de proyecto |
| `lead@demo.local` | tenant demo | Líderes de equipo |
| `support@platform.local` (opcional en el seed) | plataforma | `platform_support` |

En desarrollo los correos no salen: el contenido (códigos OTP, enlaces de invitación) aparece en el log del servidor con el prefijo `[MAIL:console]`.

---

## 4. Modelo de datos

15 tablas, agrupadas por responsabilidad.

```
IDENTIDAD        users · user_otps · refresh_tokens
CATÁLOGO         modules · permissions · roles · role_permissions      (sincronizado desde código)
COMERCIAL        plans · plan_modules                                  (panel de plataforma)
TENANTS          tenants · tenant_settings · tenant_users · invitations
GRUPOS           permission_groups · permission_group_members · permission_group_assignables · invitation_groups
PLATAFORMA       platform_admins
AUDITORÍA        audit_log
```

### Relaciones clave

```
plans ──< plan_modules >── modules ──< permissions >──< role_permissions >── roles
  │
  └──< tenants ──< tenant_users >── users
         │              └──< permission_group_members >── permission_groups (permissions text[])
         ├──< tenant_settings (1:1)
         └──< invitations

users ── platform_admins (role_id → roles, scope 'platform')
```

### Garantías que impone la propia BD

- **Scope de rol a nivel de BD.** `platform_admins` usa una clave foránea compuesta (y la conservan `tenant_users` e `invitations`, donde `role_id` ya es solo histórico y admite nulo) `(role_id, role_scope)` hacia `roles (id, scope)`, con un `CHECK` fijo. Resultado: es imposible asignar un rol de plataforma a una membresía de tenant, aunque el código falle.
- Un usuario tiene **una sola membresía por tenant** (`UNIQUE (tenant_id, user_id)`) y puede estar en **varios grupos**.
- Una sola invitación pendiente por correo y tenant (índice único parcial).
- `audit_log` **no** tiene clave foránea a `tenants`, para conservar el historial aunque el tenant se elimine.
- Los correos son `citext` (sin distinguir mayúsculas).

### Convención para tablas de negocio futuras

Toda tabla de negocio (facturas, productos…) lleva `tenant_id uuid NOT NULL`, índice por `tenant_id`, y **toda consulta filtra por el tenant del token**. Más adelante se añade Row Level Security como segunda defensa.

### Migraciones existentes

`InitialSchema` → `RefreshTokenContext` → `PlatformIndexes` → `OtpPurpose` → `Invitations`.

---

## 5. El catálogo es código

Módulos, permisos y roles **se definen en el repositorio** y se sincronizan a la BD. La BD es una copia para poder hacer JOINs.

### Por qué en código y no en la BD

Cada permiso está atado a un `@RequirePermissions('...')` en un controlador. Un permiso que existe solo en la BD no protege nada; un endpoint que usa un permiso que no está en la BD queda inaccesible. Definirlos en un solo sitio evita ambas desincronizaciones, y además queda versionado, revisado y revertible con Git.

### Dónde vive

```
modules/access-control/
  define-module.ts           defineModule() con tipos literales
  catalog/*.module-def.ts    un archivo por módulo
  catalog/index.ts           CATALOG, tipos PermissionCode / ModuleCode, PLAN_ASSIGNABLE_MODULE_CODES
  roles.definition.ts        roles predefinidos y sus permisos
  sync/catalog-validator.ts  validación pura, sin BD
  sync/catalog-sync.service.ts
```

Los tipos se derivan del catálogo, así que `@RequirePermissions('invoicez:read')` **no compila**.

### Tipos de módulo

| Tipo | Ejemplo | Tiene `:access` | Se ve cuando |
|---|---|---|---|
| De plan | `sales`, `inventory` | Sí | El plan del tenant lo incluye **y** algún grupo de la persona tiene su `:access` |
| Núcleo | `users`, `settings` | No | Siempre disponible; lo protegen solo sus permisos de acción |
| Contenedor | `catalog` | No | Agrupa permisos compartidos (`products:read`); no es pantalla |
| Plataforma | `platform` | Sí | Solo en contexto `platform`; nunca va en un plan |

Solo se pueden asignar a un plan los módulos de scope `tenant` con permiso `:access` (hoy `sales` e `inventory`).

### Tipos de permiso

| Tipo | Formato | Para qué |
|---|---|---|
| `module_access` | `<modulo>:access` | **Único** que decide si un módulo se muestra |
| `action` | `<recurso>:<accion>` | Decide si se puede ejecutar una operación |

**Un permiso, un significado.** Un permiso de acción puede ser usado por varios módulos (`products:read` lo usan Ventas e Inventario) sin hacer aparecer ninguno: eso solo lo decide `:access`. Si un permiso se usa «para fines distintos», se parte en dos.

### Catálogo actual

| Módulo | Scope | Permisos |
|---|---|---|
| `platform` | platform | `platform:access`, `tenants:read`, `tenants:manage`, `plans:read`, `plans:manage`, `platform-admins:manage`, `audit:read` |
| `users` | tenant (núcleo) | `users:read`, `users:create`, `users:update`, `users:assign-role` |
| `settings` | tenant (núcleo) | `settings:read`, `settings:update` |
| `catalog` | tenant (contenedor) | `products:read`, `products:create`, `products:update` |
| `sales` | tenant | `sales:access`, `invoices:read`, `invoices:create`, `invoices:cancel` |
| `inventory` | tenant | `inventory:access`, `stock:read`, `stock:update` |

### Roles predefinidos

Los de plataforma deciden qué puede hacer cada `platform_admin`. Los de tenant ya no se asignan a personas: la migración `PermissionGroups` los usó para crear los grupos iniciales de cada empresa (ver «Grupos de permisos»).

| Rol | Scope | Permisos |
|---|---|---|
| `super_admin` | platform | Todos los de plataforma (`'*'`) |
| `platform_support` | platform | `platform:access`, `tenants:read`, `plans:read` |
| `tenant_admin` | tenant | Todos los de tenant (`'*'`); los `:access` dependen del plan |
| `team_lead` | tenant | `users:*` (4), `sales:access`, `products:read`, `invoices:read`, `invoices:create` |
| `seller` | tenant | `sales:access`, `products:read`, `invoices:read`, `invoices:create` |
| `warehouse` | tenant | `inventory:access`, `products:read`, `stock:read`, `stock:update` |

### El sync (`CatalogSyncService`)

Corre en `onApplicationBootstrap` y es **idempotente**, todo dentro de una transacción con un `pg_advisory_xact_lock` (para que dos instancias arrancando a la vez no choquen):

1. `assertCatalogIsValid()` falla **antes de tocar la BD** si hay módulos o permisos duplicados, un `:access` mal nombrado, un rol que usa un permiso inexistente o un rol `tenant` con un permiso `platform`.
2. Upsert por `code` de módulos, permisos y roles. **Los `id` (uuid) nunca cambian.**
3. Lo que desapareció del código se marca `is_active = false`; **nunca se borra**.
4. `role_permissions` de los roles de código se **reconstruye completo** en cada sync: el código manda.
5. No toca `plan_modules`: qué incluye cada plan es decisión comercial.

> Para producción se recomienda sacar el sync del arranque y ejecutarlo como paso de despliegue previo a levantar la app.

---

## 6. El modelo de acceso

### La regla central

> **Permiso efectivo = suma de los permisos de todos sus grupos**; los `:access`, solo si el plan incluye el módulo

Calculada por `AccessService.getAccess(user)` y devuelta en `GET /api/me/access`:

- **Contexto tenant.** Requiere membresía `active`, usuario `active`, y tenant `active`. Se suman los permisos de sus grupos con la función SQL `tenant_member_permissions(member)`. Los de **acción** se conservan siempre, aunque el plan no incluya el módulo; los `:access` solo si el plan incluye ese módulo. También devuelve `modules` (los del plan).
- **Contexto plataforma.** Los permisos de scope `platform` del rol del `platform_admin`.
- **Contexto `none`.** Sin permisos.

Quien no está en ningún grupo puede entrar, pero no recibe ningún permiso.

### Grupos de permisos

Cada empresa crea sus grupos en «Usuarios y permisos > Grupos». Un grupo define qué acciones permite, a qué otros grupos pueden sumar personas sus miembros (`permission_group_assignables`) y quiénes están en él. Los cambios aplican de inmediato.

- **Grupos iniciales:** Administradores, Líderes de equipo, Colaboradores y Responsables de proyecto. Se pueden cambiar, salvo Administradores.
- **Administradores** (`is_admin`) tiene todos los permisos, no se edita ni se elimina, y conserva al menos una persona activa (`LAST_ADMIN`).
- **Grupo por defecto** (`is_default`): recibe a quienes se invitan desde un proyecto. Siempre hay uno y no se elimina.
- **`users:manage-groups`** permite crear y configurar grupos. Solo un administrador lo concede, y quien lo tiene no puede dar permisos que no tiene (`PERMISSION_NOT_GRANTABLE`).
- **`users:assign-role`** permite agregar y quitar personas, y solo en los grupos que los grupos propios tienen como asignables (`GROUP_NOT_ASSIGNABLE`).
- **Nadie cambia sus propios grupos** (`CANNOT_MODIFY_SELF`).
- Un grupo con personas o invitaciones vigentes no se elimina (`GROUP_NOT_EMPTY`).

En SQL, `canSql('tu.id', 'permiso')` (`access-control/groups.sql.ts`) comprueba el permiso de una membresía.

### Caché

En memoria, 60 s, clave `userId|ctx|tenantId`. Se invalida **después del commit** con `invalidateUser`, `invalidateTenant` o `invalidateAll` en cada cambio de grupos, plan, estado o membresía. Con varias instancias hay que pasarla a Redis (solo cambia esta clase); mientras tanto, desfase máximo de 60 s entre instancias.

---

## 7. Autenticación y sesiones

### Contextos de sesión

Cada token se emite para **un contexto**:

| `ctx` | Significado |
|---|---|
| `none` | Login hecho, contexto aún sin elegir |
| `platform` | Operando como administrador de plataforma |
| `tenant` | Operando dentro de un tenant concreto (`tid` en el token) |

Un mismo usuario puede tener varios (admin de plataforma y miembro de tenants). Con un solo contexto, el login lo selecciona automáticamente.

### Tokens

- **Access token**: JWT HS256, 15 min. Payload: `sub` (usuario), `ctx`, `tid` (tenant), `sid` (id de sesión), `mcp` (debe cambiar contraseña).
- **Refresh token**: 48 bytes aleatorios, **opaco**; en BD solo se guarda su SHA-256 en `refresh_tokens`, junto con el contexto de esa sesión.
- **Rotación estricta**: cada `refresh` revoca el token usado y emite uno nuevo. La revocación es atómica (`UPDATE ... WHERE revoked_at IS NULL`).
- **Detección de robo**: si llega un refresh token ya usado, se **revocan todas las sesiones del usuario** y se responde 401.
- En cada refresh se **revalida** que el usuario siga activo y que su contexto siga vigente (membresía activa y tenant activo, o `platform_admin`).

### Flujos

```
LOGIN        email + contraseña ─► argon2.verify (con hash falso si el email no existe,
             para no filtrar usuarios por tiempos) ─► lista de contextos
               · 1 contexto  ─► sesión directa en ese contexto
               · varios      ─► sesión ctx 'none' ─► POST /auth/select-context

SELECT       valida que el usuario tenga ese contexto ─► revoca la sesión actual ─► emite una nueva
CONTEXT

REFRESH      token usado ─► revocación atómica ─► revalidación ─► tokens nuevos

LOGOUT       revoca la sesión (el access token ya emitido vive hasta 15 min)
```

---

## 8. Contraseñas y OTP

### Cambio obligatorio

Si `users.must_change_password = true`, el JWT lleva `mcp: true` y el `AccessGuard` responde **403 `PASSWORD_CHANGE_REQUIRED`** en todo menos en `POST /auth/password/change` y `POST /auth/logout` (marcados con `@AllowPendingPasswordChange()`). Incluye `/me/access`, `select-context` y `contexts`. Lo impone el backend, no el frontend.

### Política de contraseñas

Entre 10 y 128 caracteres, no está en la lista de contraseñas obvias ni es un carácter repetido, no es solo dígitos, no contiene la parte local del correo y, al cambiarla, no es igual a la actual. Los errores se devuelven como **códigos** (`too_short`, `too_long`, `too_common`, `only_digits`, `contains_email`, `same_as_current`) para que el frontend los traduzca.

### Cambio con sesión (`/auth/password/change`)

Verifica la contraseña actual (**400**, nunca 401, para no disparar el refresh del interceptor), valida la política, y en **una transacción** guarda la nueva, limpia `must_change_password`, **revoca todas las sesiones** y audita. Devuelve una sesión **nueva** en el mismo contexto. Envía un correo de aviso.

### Recuperación (`/auth/password/forgot` y `/reset`)

- `forgot` responde **siempre lo mismo** y trabaja en segundo plano: no revela si el correo existe, ni por contenido ni por tiempos.
- El código es de **6 dígitos** y se guarda como **HMAC-SHA256** con `OTP_SECRET` y el id del usuario (un hash simple de 1.000.000 de combinaciones se rompería al instante si se filtrara la BD).
- Vence a los **10 min**, un solo uso, **5 intentos**. Cada intento se consume de forma atómica *antes* de comparar, así las peticiones en paralelo no multiplican las adivinanzas.
- Límites de emisión: 1 por minuto y 5 por hora por usuario. Pedir uno nuevo invalida los anteriores.
- `reset` exitoso: guarda la contraseña, **revoca todas las sesiones**, audita y envía aviso. Después hay que iniciar sesión.

### Limpieza programada

Un cron diario (3 a. m.) borra OTP vencidos, refresh tokens vencidos o revocados hace más de 30 días (se conservan ese tiempo para detectar reutilización) e invitaciones cerradas hace más de 90 días.

---

## 9. Pipeline de una petición

Tres guards globales, **en este orden** (el orden de `APP_GUARD` es el de ejecución):

```
Petición
  │
  ├─ 1. ThrottlerGuard      límite de peticiones (100/min global; más estricto en login, reset, etc.)
  │
  ├─ 2. JwtAuthGuard        valida el JWT; salta si el endpoint es @Public()
  │
  └─ 3. AccessGuard         autorización
        a. @Public()                                         → pasa
        b. sin usuario                                       → 401
        c. mustChangePassword y sin @AllowPendingPasswordChange → 403 PASSWORD_CHANGE_REQUIRED
        d. sin @RequirePermissions/@RequireModule:
              con @AuthOnly()                                → pasa
              sin nada                                       → 403 «Endpoint sin política de acceso»
        e. ctx 'none'                                        → 403 «Debes seleccionar un contexto»
        f. getAccess() nulo                                  → 403 «Sin acceso vigente en este contexto»
        g. @RequireModule: al menos UNO en el plan (any-of)  → si no, 403 «Módulo no incluido en el plan»
        h. @RequirePermissions: TODOS (all-of)               → si no, 403 «Permisos insuficientes»
        i. pasa; el controlador recibe req.access
```

### Decoradores

| Decorador | Uso |
|---|---|
| `@Public()` | Sin autenticación (login, refresh, preview de invitación…) |
| `@AuthOnly()` | Solo sesión válida, sin permisos (`/me/access`, `select-context`…) |
| `@AllowPendingPasswordChange()` | Permitido aunque deba cambiar la contraseña |
| `@RequirePermissions(...)` | Requiere **todos** los permisos listados |
| `@RequireModule(...)` | Requiere **al menos uno** de los módulos en el plan |
| `@CurrentUser()` | Inyecta `AuthUser { userId, ctx, tenantId, sessionId, mustChangePassword }` |
| `@ClientIp()` | IP del cliente (para auditoría) |

Endpoints de plataforma usan solo `@RequirePermissions` (en contexto plataforma `modules` está vacío). Endpoints de tenant que dependen de un módulo de plan usan ambos:

```ts
@Get('invoices')
@RequireModule('sales')
@RequirePermissions('invoices:read')
list(@CurrentUser() u: AuthUser) {
  const tenantId = tenantOf(u);   // siempre del token
  // ...
}
```

Para endpoints compartidos entre módulos: `@RequireModule('sales', 'inventory')` (any-of) más el permiso de acción.

---

## 10. Plataforma: planes, tenants y auditoría

Todo bajo `/api/platform/*`, protegido con permisos de scope `platform`. Un token de tenant no puede llegar aquí porque sus permisos nunca los incluyen.

### Planes

- Se crean con límites (`max_users`, `max_projects`, `storage_limit_bytes`) y módulos asignables. `code` inmutable.
- `PUT /platform/plans/:id/modules` **reemplaza** el conjunto de módulos. Si quita módulos de un plan con tenants activos, responde **409** con `affectedTenants` y exige reenviar `confirmRemoval: true`. Al confirmar, invalida toda la caché de acceso.
- No se bajan los límites por debajo del uso real (409 con la lista de tenants afectados).
- Un plan con tenants **no se desactiva**; hay que moverlos antes.

### Tenants

- **Alta**: crea el tenant, su `tenant_settings` y una **invitación de `tenant_admin`** (no hay usuario ni contraseña temporal). Rechaza slugs reservados (`admin`, `api`, `app`…) y planes inactivos.
- **Estados**: `active ↔ suspended`, y cualquiera → `cancelled` (terminal). Cualquier cambio invalida la caché del tenant y **corta el acceso al instante**; el refresh también falla porque exige tenant activo.
- **Cambio de plan**: rechaza planes inactivos, tenants cancelados y planes cuyo `max_users` sea menor que los usuarios activos.
- Cancelar **no borra datos**, solo bloquea el acceso. La retención es un proceso aparte.
- `POST /platform/tenants/:id/admin-invitation` reinvita a un administrador (reemplaza la invitación vigente).

### Auditoría (`audit_log`)

`AuditService.log(entry, tx)` recibe el `EntityManager` de la transacción: el registro se confirma o revierte **junto con el cambio**. Se consulta con `GET /platform/audit` (filtros por tenant, actor, prefijo de acción y fechas).

Acciones registradas hoy: `plan.created|updated|modules_changed|activated|deactivated`, `tenant.created|updated|suspended|reactivated|cancelled|plan_changed`, `user.password_changed|password_reset`, `member.groups_changed|deactivated|reactivated`, `group.created|updated|deleted|members_changed`, `invitation.created|resent|revoked|accepted`.

> **Nunca** se registran contraseñas, tokens ni códigos en `metadata`.

---

## 11. Usuarios del tenant e invitaciones

### Invitaciones

- Tabla propia: **hasta que se acepta no existe fila en `tenant_users`**.
- Token de 256 bits (43 caracteres), de un solo uso; en BD solo su SHA-256. Vence a los **7 días**.
- El enlace es `{APP_URL}/accept-invitation#token=...`. El token va en el **fragmento** (no llega a logs de servidores ni a `Referer`).
- `max_users` cuenta **miembros activos + invitaciones pendientes vigentes**. Se verifica al invitar, al reactivar y al reenviar una vencida. Al aceptar solo cuenta activos, porque el cupo ya estaba reservado.
- El correo se envía **después del commit**. Si falla, la invitación existe y la respuesta trae `emailSent: false` para ofrecer reenviar.

### Dos formas de aceptar

```
GET /auth/invitations/preview?token=…  → { email, tenantName, groupNames, userExists, expiresAt }

  userExists = false  →  POST /auth/invitations/accept   (público)
                         crea la cuenta con la contraseña elegida, la une al tenant
                         y devuelve la misma respuesta que el login

  userExists = true   →  el usuario inicia sesión y llama POST /auth/invitations/claim
                         el backend exige que su email coincida con el de la invitación
                         (así nadie se une a una cuenta ajena solo con el enlace)
```

### Reglas de gestión de miembros

- Un administrador asigna cualquier grupo y gestiona a cualquiera.
- Los demás solo **asignan** los grupos que los suyos tienen como asignables, y solo **gestionan** (cambiar grupos, desactivar, reactivar) a quien está por completo dentro de ellos (`USER_NOT_MANAGEABLE`).
- **Nunca** puedes modificarte a ti mismo (`CANNOT_MODIFY_SELF`).
- El tenant siempre conserva al menos un administrador activo (`LAST_ADMIN`).

Ejemplo: con los grupos iniciales, un Líder de equipo puede sumar personas a Líderes de equipo y a Colaboradores, pero no tocar a un administrador. `GET /groups` marca cada grupo con `editable` y `assignable`, y `GET /users` marca cada fila con `manageable` e `isSelf`, para que la UI habilite o no las acciones.

Efectos: cambiar los grupos invalida la caché del usuario al instante; **desactivar** además revoca sus sesiones **en ese tenant** (las de otros contextos no se tocan).

---

## 12. Convenciones de código (obligatorias)

1. **Tenant solo del token.** Usa `tenantOf(user)`; nunca aceptes `tenantId` del cliente para decidir dónde operar.
2. **Transacción + auditoría juntas.** `audit.log(..., tx)` dentro de la misma transacción.
3. **Invalida la caché después del commit**, nunca dentro. Si no, una petición concurrente podría volver a cachear datos viejos.
4. **Bloqueos con orden fijo.** `SELECT ... FOR UPDATE` primero sobre la fila del **tenant**, luego sobre la entidad (invitación, membresía). Evita interbloqueos y serializa operaciones que comparten cupos o reglas.
5. **Reclamos atómicos.** Para consumir algo de un solo uso (refresh token, OTP, invitación): `UPDATE ... WHERE usado = false` y comprobar filas afectadas.
6. **SQL parametrizado siempre.** `WhereBuilder` arma filtros con `$1, $2…`; `escapeLike` para búsquedas `LIKE`. Nunca concatenar valores.
7. **Errores con `code`.** Los errores de negocio devuelven `{ message, code, ...datos }` para que el frontend decida sin parsear textos.
8. **Sin borrados físicos** en el catálogo, planes, miembros o tenants.
9. **No filtrar existencia.** En flujos públicos (login, forgot, invitaciones) las respuestas y tiempos no deben revelar si un correo o token existe.
10. **Trabajo costoso fuera de las transacciones.** Por ejemplo, el hash de argon2 se calcula antes de abrir la transacción.

---

## 13. Referencia de endpoints

Prefijo `/api`. Estado: ✅ implementado · 🟡 temporal.

### Sesión y cuenta

| Método | Ruta | Acceso | Notas |
|---|---|---|---|
| POST | `/auth/login` | Público, 5/min | `{ email, password }` |
| POST | `/auth/refresh` | Público, 20/min | `{ refreshToken }` |
| POST | `/auth/select-context` | Sesión | `{ type, tenantId? }` |
| POST | `/auth/logout` | Sesión (permitido con cambio pendiente) | 204 |
| GET | `/auth/contexts` | Sesión | Contextos vigentes del usuario |
| GET | `/me/access` | Sesión | `{ ctx, tenantId, permissions[], modules[] }` |
| POST | `/auth/password/change` | Sesión (permitido con cambio pendiente), 5/min | |
| POST | `/auth/password/forgot` | Público, 3/min | Respuesta constante |
| POST | `/auth/password/reset` | Público, 5/min | `{ email, code, newPassword }` |
| GET | `/auth/invitations/preview` | Público, 10/min | `?token=` |
| POST | `/auth/invitations/accept` | Público, 5/min | Crea cuenta y abre sesión |
| POST | `/auth/invitations/claim` | Sesión, 10/min | Para correos con cuenta |

### Plataforma (`/platform/*`)

| Método | Ruta | Permiso |
|---|---|---|
| GET | `/platform/modules` | `plans:read` |
| GET · POST | `/platform/plans` | `plans:read` · `plans:manage` |
| GET · PATCH | `/platform/plans/:id` | `plans:read` · `plans:manage` |
| PUT | `/platform/plans/:id/modules` | `plans:manage` |
| POST | `/platform/plans/:id/activate` · `/deactivate` | `plans:manage` |
| GET · POST | `/platform/tenants` | `tenants:read` · `tenants:manage` |
| GET · PATCH | `/platform/tenants/:id` | `tenants:read` · `tenants:manage` |
| PUT | `/platform/tenants/:id/plan` | `tenants:manage` |
| POST | `/platform/tenants/:id/suspend` · `/reactivate` · `/cancel` | `tenants:manage` |
| POST | `/platform/tenants/:id/admin-invitation` | `tenants:manage` |
| GET | `/platform/audit` | `audit:read` |

### Tenant

| Método | Ruta | Permiso |
|---|---|---|
| GET | `/users` | `users:read` |
| PUT | `/users/:userId/groups` | `users:assign-role` |
| GET | `/groups` | `users:read`, `users:create` o `users:manage-groups` |
| POST · PATCH · DELETE | `/groups` · `/groups/:id` | `users:manage-groups` |
| PUT | `/groups/:id/members` | `users:assign-role` |
| POST | `/users/:userId/deactivate` · `/reactivate` | `users:update` |
| GET | `/users/invitations` | `users:read` |
| GET | `/users/invitations/tracking` | `users:read` |
| GET | `/auth/invitations/open/:trackId.gif` | Público, 60/min |
| POST | `/users/invitations` | `users:create` |
| POST | `/users/invitations/:id/resend` | `users:create` |
| DELETE | `/users/invitations/:id` | `users:create` |

🟡 `GET/POST /demo/*`: endpoints de prueba (facturas, stock, productos, plataforma, sin política). Se eliminan al construir módulos reales.

---

## 14. Errores

### Códigos HTTP

| HTTP | Cuándo |
|---|---|
| 400 | Validación de DTO, o error de negocio con `code` |
| 401 | Token ausente, vencido o inválido; credenciales incorrectas; refresh inválido |
| 403 | Falta de acceso (mensajes del guard abajo) o regla de negocio |
| 404 | Recurso no encontrado en el ámbito actual |
| 409 | Conflicto de estado o de integridad |
| 429 | Límite de peticiones |

### Mensajes 403 del `AccessGuard`

`Debes seleccionar un contexto` · `Sin acceso vigente en este contexto` · `Módulo no incluido en el plan` · `Permisos insuficientes` · `Endpoint sin política de acceso` (error de desarrollo).

### Códigos de negocio (`code`)

| Código | HTTP | Significado |
|---|---|---|
| `PASSWORD_CHANGE_REQUIRED` | 403 | Debe cambiar la contraseña antes de seguir |
| `INVALID_CURRENT_PASSWORD` | 400 | Contraseña actual incorrecta |
| `WEAK_PASSWORD` | 400 | No cumple la política (`errors[]` con los motivos) |
| `INVALID_CODE` | 400 | OTP inválido, vencido o agotado |
| `INVALID_INVITATION` | 400 | Invitación inválida, vencida, usada o revocada |
| `GROUP_NOT_FOUND` | 400 | Grupo inexistente en la empresa |
| `GROUP_NOT_ASSIGNABLE` | 403 | El actor no puede sumar ni quitar personas de ese grupo |
| `PERMISSION_NOT_GRANTABLE` | 403 | El actor no puede dar o quitar ese permiso |
| `GROUP_NAME_TAKEN` | 409 | Ya hay un grupo con ese nombre |
| `GROUP_NOT_EMPTY` | 409 | Tiene personas o invitaciones vigentes |
| `GROUP_IS_DEFAULT` | 409 | Es el grupo por defecto |
| `USER_NOT_MANAGEABLE` | 403 | El usuario destino está en grupos fuera del alcance del actor |
| `CANNOT_MODIFY_SELF` | 403 | No puedes modificar tu propia cuenta |
| `INVITATION_EMAIL_MISMATCH` | 403 | La invitación es para otra cuenta |
| `LAST_ADMIN` | 409 | Debe quedar al menos un administrador |
| `USER_LIMIT_REACHED` | 409 | Cupo del plan lleno (`maxUsers`, `active`, `pending`) |
| `ALREADY_MEMBER` | 409 | El usuario ya pertenece al tenant |
| `INVITATION_PENDING` | 409 | Ya hay una invitación vigente (`invitationId`) |
| `ACCOUNT_EXISTS` | 409 | El correo ya tiene cuenta: iniciar sesión y usar `claim` |
| `RESEND_COOLDOWN` | 429 | Espera un minuto para reenviar |

---

## 15. Variables de entorno

La app **no arranca** si falta alguna obligatoria. Mantén `.env.example` sin valores reales y `.env` fuera de Git.

| Variable | Descripción |
|---|---|
| `NODE_ENV`, `PORT` | Entorno y puerto |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Conexión a PostgreSQL |
| `JWT_ACCESS_SECRET` | Mínimo 32 caracteres |
| `JWT_ACCESS_TTL` | p. ej. `15m` |
| `REFRESH_TTL_DAYS` | p. ej. `30` |
| `OTP_SECRET` | Mínimo 32 caracteres, **distinto** del secreto JWT |
| `OTP_TTL_MINUTES` | Por defecto 10 |
| `INVITATION_TTL_DAYS` | Por defecto 7 |
| `API_URL` | Opcional. URL pública de esta API, para saber si se abrió el correo de invitación. En Render se toma sola |
| `APP_URL`, `APP_NAME` | URL del frontend (para enlaces) y nombre en los correos |
| `MAIL_DRIVER` | `console` o `smtp` (`console` **prohibido** en producción) |
| `MAIL_FROM` | Remitente |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | Solo con `MAIL_DRIVER=smtp` |

Correo previsto: **Resend** al inicio (plan gratuito, SMTP o API); migrar a Cloudflare Email Service es cambiar variables. Enviar desde un subdominio con SPF, DKIM y DMARC.

---

## 16. Recetas: cómo extender el sistema

### Crear un módulo nuevo

1. Crear `catalog/<modulo>.module-def.ts` con `defineModule({ code, name, scope, permissions })`. Si es un módulo de plan, incluir `<modulo>:access` y los permisos de acción.
2. Registrarlo en `CATALOG` (`catalog/index.ts`). Los tipos se actualizan solos.
3. Administradores lo recibe solo. Para darlo a los grupos que ya existen hace falta una migración; si no, cada empresa lo marca en su pantalla de grupos.
4. Backend: controladores con `@RequireModule('<codigo>')` y `@RequirePermissions(...)`; tablas con `tenant_id`.
5. Frontend: ruta con `data.permissions: ['<codigo>:access']` y entrada de menú.
6. Tests: 403 sin permiso, 403 si el plan no incluye el módulo, y aislamiento entre tenants.
7. **Desplegar** → el sync crea módulo y permisos. Hasta aquí **nadie lo ve**.
8. Desde el panel de plataforma, agregar el módulo a los planes que correspondan. Recién entonces aparece a los tenants.

Esto permite desplegar un módulo «apagado», probarlo con un tenant de pruebas y lanzarlo comercialmente sin otro despliegue.

### Qué requiere redesplegar y qué no

| Cambio | ¿Despliegue? |
|---|---|
| Crear un módulo o permiso | Sí |
| Crear un grupo o cambiar sus permisos | No (cada empresa, en «Grupos») |
| Qué módulos incluye un plan | No (panel de plataforma) |
| Crear tenants y planes, cambiar el plan de un tenant | No |
| Agregar o quitar personas de un grupo | No |

### Cambios sobre el catálogo existente

| Cambio | Qué hacer |
|---|---|
| Agregar un permiso a un módulo | Añadirlo al `module-def` y, con una migración, a los grupos que lo necesiten |
| Renombrar un código | **Evitarlo.** El `code` es el identificador estable: crear uno nuevo y deprecar el anterior |
| Quitar un permiso | Quitarlo del código; el sync lo marca inactivo y deja de aplicar en los grupos |
| Dividir un permiso en dos | Crear los dos nuevos, asignarlos con una migración a los grupos que tenían el original, deprecar el viejo |

### Nuevo endpoint de tenant (patrón)

```ts
@Controller('invoices')
export class InvoicesController {
  @Post()
  @RequireModule('sales')
  @RequirePermissions('invoices:create')
  create(@Body() dto: CreateInvoiceDto, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.service.create(tenantOf(u), dto, u, ip);   // tenant del token
  }
}
```

En el servicio: transacción, filtro por `tenant_id` en cada consulta, `audit.log(..., tx)` si el cambio es sensible, y `access.invalidate*` **después** del commit si afecta permisos.

---

## 17. Verificación manual rápida

Comprobaciones que validan el diseño de punta a punta (todas con los usuarios del seed):

| Prueba | Resultado esperado |
|---|---|
| `seller` en `GET /demo/invoices` | 200 |
| `seller` en `GET /demo/stock` | 403 (módulo no incluido en el plan) |
| `warehouse` en `GET /demo/invoices` | 403 (sin `invoices:read`) |
| `/demo/products` con `seller` y con `warehouse` | 200 (endpoint compartido, any-of) |
| `/demo/sin-politica` | 403; sin token, 401 |
| `admin@demo.local` en `/platform/tenants` | 403 |
| `admin@platform.local`: login | `active: null` y dos contextos; con `ctx none` casi todo da 403 |
| Refresh con el mismo token dos veces | La segunda da 401 y cierra todas las sesiones |
| Suspender un tenant | Sus usuarios reciben 403 al instante y su refresh da 401 |
| Quitar un módulo del plan sin `confirmRemoval` | 409 con `affectedTenants` |
| Un Líder de equipo invita al grupo Administradores | 403 `GROUP_NOT_ASSIGNABLE` |
| Invitar sobre el cupo del plan | 409 `USER_LIMIT_REACHED` |
| Aceptar dos veces la misma invitación | La segunda da 400 `INVALID_INVITATION` |

---

## 18. Limitaciones conocidas y hoja de ruta

### Limitaciones actuales

- **Los access tokens ya emitidos viven hasta 15 min** tras logout, cambio de contraseña o desactivación. Lo que se corta de inmediato es la renovación y, vía caché de acceso, los permisos. Corte inmediato total: verificar `sid` contra sesiones revocadas.
- **Sin bloqueo de cuenta** por intentos fallidos de login; solo límite de peticiones por IP.
- **Caché de acceso en memoria**: con varias instancias, un desfase de hasta 60 s.
- **El refresh token viaja en el body** (cómodo en desarrollo). En producción, cookie `HttpOnly; Secure; SameSite`.
- **Política de contraseñas básica**. Se puede reforzar con `zxcvbn` o consulta de contraseñas filtradas (k-anonimato).
- **El plan no limita las acciones en la API**: solo la web oculta los módulos que el plan no incluye. Un permiso de acción sigue valiendo si se llama a la API directamente.
- **Cambiar de plan** valida contra usuarios activos pero no contra invitaciones pendientes; se corrige al aceptar, porque el cupo se vuelve a verificar.
- **Sin CRUD de `platform_admins`**: el permiso `platform-admins:manage` existe pero no hay endpoints.

### Bootstrap inicial del superadministrador

El comando de un solo uso `npm run admin:bootstrap` crea `stargrow2025@gmail.com` (Star Grow Studio) como `super_admin` de plataforma. Requiere `NODE_ENV=production`, una terminal interactiva, la conexión de producción configurada y que las migraciones y el catálogo de acceso ya estén aplicados. Pide la contraseña dos veces sin mostrarla, exige 12 caracteres, guarda un hash Argon2, fuerza el cambio de contraseña al primer inicio y registra auditoría. Si el correo ya existe, se detiene sin cambiar la cuenta.

En el servidor, después de desplegar una build que incluya el comando, ejecútalo una sola vez desde el directorio del backend con sus variables de producción cargadas:

```bash
NODE_ENV=production node dist/database/bootstrap-platform-admin.js
```

En PowerShell:

```powershell
$env:NODE_ENV = 'production'
node dist/database/bootstrap-platform-admin.js
Remove-Item Env:NODE_ENV
```

No uses `npm run seed` en producción. La contraseña se escribe en el prompt oculto y no debe ponerse en argumentos, archivos ni logs.
- **Sin cambio de correo** de una cuenta.
- **Abuso del correo de invitación** acotado por cupos, cooldown y rate limit; con registro abierto de tenants, añadir un tope diario por tenant.

### Hoja de ruta sugerida

1. **Primer módulo de negocio real** (p. ej. catálogo de productos): estrena el patrón completo con `tenant_id`, Row Level Security y guards de módulo y permiso. Es la mejor prueba del diseño.
2. **Endurecimiento de autenticación**: bloqueo por intentos, revocación inmediata por `sid`, refresh en cookie.
3. **Módulo `storage`** con Cloudflare R2: bucket privado, claves `tenants/{tenantId}/…`, URLs prefirmadas, tabla `files`, cuota con `plans.storage_limit_bytes`.
4. **Producción**: sync del catálogo como paso de despliegue, caché en Redis, proveedor SMTP real con dominio autenticado, CI/CD con pruebas e2e de 403.

---

## 19. Por qué se decidió así (resumen)

| Decisión | Motivo |
|---|---|
| Monolito modular, no microservicios | Menos costo e infraestructura; transacciones reales; el modelo aún cambia mucho |
| Catálogo de permisos en código | Un solo origen de verdad, tipado, versionado y revisable; sin desincronización con los endpoints |
| Plan separado de los grupos | Lo comercial (qué módulos se venden) lo decide la plataforma; quién puede hacer qué, cada empresa |
| `:access` separado de los permisos de acción | Un permiso compartido no hace aparecer módulos ajenos |
| Grupos configurables por empresa | Cada una organiza sus permisos por pantalla y acción, sin desplegar; el código solo define qué acciones existen |
| Contexto de sesión explícito | Un usuario puede ser admin de plataforma y miembro de tenants sin mezclar privilegios |
| Refresh tokens opacos y rotativos | Se pueden revocar; la reutilización delata un robo |
| Invitaciones en tabla aparte | No existen miembros «a medias»; el cupo se reserva; no hay contraseñas temporales circulando |
| Anti-autoescalada por subconjunto | Se deriva de los permisos existentes, sin tablas ni configuración adicionales |
| Auditoría en la misma transacción | Sin cambios sin registro ni registros sin cambio |
| Invalidar caché tras el commit | Evita que una petición concurrente cachee datos obsoletos |
| FK compuesta `(role_id, role_scope)` | La BD garantiza que los roles de plataforma y de tenant no se mezclen |

---

## 20. Glosario

- **Tenant**: empresa cliente de la plataforma.
- **Contexto**: «sombrero» con el que opera una sesión: plataforma, un tenant concreto, o `none`.
- **Plan**: paquete comercial con límites y módulos incluidos.
- **Módulo de plan / núcleo / contenedor**: ver sección 5.
- **Permiso efectivo**: resultado de sumar los grupos de la persona y combinarlos con el plan; lo que devuelve `/me/access`.
- **Scope**: ámbito de un rol o permiso (`platform` o `tenant`).
- **Sync**: proceso que copia el catálogo del código a la BD al arrancar.
- **Claim**: aceptar una invitación con una cuenta que ya existe.
