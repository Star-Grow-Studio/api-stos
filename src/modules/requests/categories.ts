export const CATEGORY_IDS = ['maintenance', 'cleaning', 'security', 'admin', 'complaint', 'other'] as const;

export interface PortalCategory {
  id: (typeof CATEGORY_IDS)[number];
  label: string;
  description: string;
  isEnabled: boolean;
  order: number;
}

const DEFAULTS: [PortalCategory['id'], string, string][] = [
  ['maintenance', 'Mantenimiento y reparaciones', 'Plomería, fallas eléctricas, cerrajería y daños locativos.'],
  ['cleaning', 'Aseo y servicios generales', 'Limpieza de áreas, recolección y desinfección.'],
  ['security', 'Seguridad y accesos', 'Controles de entrada, cámaras o novedades de vigilancia.'],
  ['admin', 'Solicitud administrativa', 'Permisos de ingreso de personal, mudanzas y trámites.'],
  ['complaint', 'Queja o reclamo', 'Inconformidades con servicios, ruidos o normas de convivencia.'],
  ['other', 'Otro requerimiento', 'Cualquier otra solicitud no contemplada.'],
];

export const defaultCategories = (): PortalCategory[] =>
  DEFAULTS.map(([id, label, description], i) => ({ id, label, description, isEnabled: true, order: i + 1 }));
