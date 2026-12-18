/** Avisos que cada persona puede encender o apagar, por canal. */
export const NOTIFICATION_CATEGORIES = ['assignments', 'requests', 'evidence', 'reports', 'alerts', 'weekly'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'] as const;
export const LOCALES = ['es-CO', 'es-ES', 'es-MX'] as const;

export interface Channels {
  email: boolean;
  push: boolean;
}

export interface UserPreferences {
  locale: (typeof LOCALES)[number];
  timezone: string;
  dateFormat: (typeof DATE_FORMATS)[number];
  notifications: Record<NotificationCategory, Channels>;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  locale: 'es-CO',
  timezone: 'America/Bogota',
  dateFormat: 'DD/MM/YYYY',
  notifications: {
    assignments: { email: false, push: true },
    requests: { email: false, push: true },
    evidence: { email: false, push: true },
    reports: { email: false, push: true },
    alerts: { email: true, push: true },
    weekly: { email: true, push: false },
  },
};

export function mergePreferences(saved: Partial<UserPreferences> | null | undefined): UserPreferences {
  return {
    ...DEFAULT_PREFERENCES,
    ...(saved ?? {}),
    notifications: { ...DEFAULT_PREFERENCES.notifications, ...(saved?.notifications ?? {}) },
  };
}

/** Deja solo valores conocidos; lo que no lo sea vuelve a lo predeterminado. */
export function sanitizePreferences(input: Partial<UserPreferences>): UserPreferences {
  const timezone = (() => {
    try {
      return input.timezone && new Intl.DateTimeFormat('es', { timeZone: input.timezone }) ? input.timezone : null;
    } catch {
      return null;
    }
  })();
  return {
    locale: LOCALES.includes(input.locale!) ? input.locale! : DEFAULT_PREFERENCES.locale,
    timezone: timezone ?? DEFAULT_PREFERENCES.timezone,
    dateFormat: DATE_FORMATS.includes(input.dateFormat!) ? input.dateFormat! : DEFAULT_PREFERENCES.dateFormat,
    notifications: Object.fromEntries(
      NOTIFICATION_CATEGORIES.map((category) => {
        const value = input.notifications?.[category];
        const fallback = DEFAULT_PREFERENCES.notifications[category];
        return [
          category,
          {
            email: typeof value?.email === 'boolean' ? value.email : fallback.email,
            push: typeof value?.push === 'boolean' ? value.push : fallback.push,
          },
        ];
      }),
    ) as UserPreferences['notifications'],
  };
}
