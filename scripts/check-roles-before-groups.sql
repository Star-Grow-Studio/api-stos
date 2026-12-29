-- Solo lectura. Correr ANTES de la migración PermissionGroups.
-- Cuenta a las personas e invitaciones cuyo rol no es uno de los cuatro que se convierten en grupo:
-- quedarían sin grupo. Sin filas, no hay nada que decidir. No muestra datos personales.
--
--   rol activo = no: ese rol ya no daba ningún acceso; quedar sin grupo no les quita nada.
--   rol activo = sí: hoy sí tienen acceso y lo perderían; hay que darles un grupo antes de seguir.
BEGIN TRANSACTION READ ONLY;

SELECT t.name AS empresa,
       r.code AS rol,
       CASE WHEN r.is_active THEN 'sí' ELSE 'no' END AS rol_activo,
       (SELECT count(*) FROM tenant_users tu
         WHERE tu.tenant_id = t.id AND tu.role_id = r.id AND tu.status = 'active') AS personas_activas,
       (SELECT count(*) FROM tenant_users tu
         WHERE tu.tenant_id = t.id AND tu.role_id = r.id AND tu.status <> 'active') AS personas_inactivas,
       (SELECT count(*) FROM invitations i
         WHERE i.tenant_id = t.id AND i.role_id = r.id
           AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS invitaciones_vigentes
  FROM tenants t CROSS JOIN roles r
 WHERE r.code NOT IN ('tenant_admin', 'team_lead', 'employee', 'owner')
   AND (EXISTS (SELECT 1 FROM tenant_users tu WHERE tu.tenant_id = t.id AND tu.role_id = r.id)
        OR EXISTS (SELECT 1 FROM invitations i WHERE i.tenant_id = t.id AND i.role_id = r.id
                      AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()))
 ORDER BY t.name, r.code;

ROLLBACK;
