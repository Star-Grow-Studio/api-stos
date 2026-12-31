/** Proyectos que alcanza algo: `null` son todos los de la empresa. */
export type Reach = string[] | null;

/** Lo que cuenta de un grupo para saber dónde valen sus permisos. */
export interface Grant {
  isAdmin: boolean;
  allProjects: boolean;
  permissions: string[];
  projectIds: string[];
}

export interface Grants {
  groups: Grant[];
  /** Proyectos asignados a la persona: en ellos valen los permisos de todos sus grupos. */
  assigned: string[];
}

export const gives = (group: Grant, code: string): boolean => group.isAdmin || group.permissions.includes(code);

/** Une lo que alcanzan los grupos que cumplen la condición. */
export function reachOf({ groups, assigned }: Grants, applies: (group: Grant) => boolean): Reach {
  const matching = groups.filter(applies);
  if (matching.some((g) => g.isAdmin || g.allProjects)) return null;
  return matching.length ? [...new Set([...matching.flatMap((g) => g.projectIds), ...assigned])] : [];
}

export const union = (a: Reach, b: Reach): Reach => (a && b ? [...new Set([...a, ...b])] : null);

export const intersection = (a: Reach, b: Reach): Reach => {
  if (!a) return b;
  return b ? a.filter((id) => b.includes(id)) : a;
};

export const includes = (reach: Reach, projectId: string | null): boolean =>
  reach === null || (projectId !== null && reach.includes(projectId));
