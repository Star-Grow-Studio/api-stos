/**
 * Se puede asignar trabajo a quien puede ejecutarlo: iniciar y cerrar la asignación y subir su
 * evidencia. Depende de los permisos que suman sus grupos, no de un grupo concreto.
 */
export const canExecuteSql = (membership: string) => `(
  SELECT count(*) = 2 FROM tenant_member_permissions(${membership}.id) rp
    JOIN permissions p ON p.id = rp.permission_id
   WHERE p.code IN ('assignments:update', 'evidence:upload'))`;
