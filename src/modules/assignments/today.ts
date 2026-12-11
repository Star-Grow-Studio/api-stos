/** El día cambia según Colombia, no según la hora del servidor. */
export const TIME_ZONE = 'America/Bogota';
export const TODAY_SQL = `(now() AT TIME ZONE '${TIME_ZONE}')::date`;

/** Hoy en `YYYY-MM-DD`. */
export const today = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());
