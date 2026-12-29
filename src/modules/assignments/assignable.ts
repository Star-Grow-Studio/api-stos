/**
 * Se puede asignar trabajo a quien puede ejecutarlo: iniciar y cerrar la asignación y subir su
 * evidencia. Depende de los permisos de su rol en la empresa, no de un rol concreto.
 */
export const canExecuteSql = (membership: string) => `(
  SELECT count(*) = 2 FROM tenant_role_permissions(${membership}.tenant_id, ${membership}.role_id) rp
    JOIN permissions p ON p.id = rp.permission_id
   WHERE p.code IN ('assignments:update', 'evidence:upload'))`;
