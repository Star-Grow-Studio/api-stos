import type { ReportSchedule } from '../settings/report-options';

export interface Period {
  periodStart: string;
  periodEnd: string;
}

const iso = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Periodo que toca informar el día `today` (`YYYY-MM-DD`), o `null` si hoy no corresponde.
 * Siempre es un periodo ya cerrado: termina antes de hoy.
 */
export function duePeriod(schedule: ReportSchedule, today: string): Period | null {
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  // En UTC para que sumar o restar días no dependa de la zona del servidor.
  const at = (m: number, d: number) => iso(new Date(Date.UTC(year, m - 1, d)));

  switch (schedule.frequency) {
    case 'weekly': {
      // 1 = lunes … 7 = domingo.
      const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7;
      return weekday === schedule.day ? { periodStart: at(month, day - 7), periodEnd: at(month, day - 1) } : null;
    }
    case 'biweekly':
      if (day === 16) return { periodStart: at(month, 1), periodEnd: at(month, 15) };
      // El día 1 cierra la segunda quincena del mes anterior.
      return day === 1 ? { periodStart: at(month - 1, 16), periodEnd: at(month, 0) } : null;
    case 'monthly':
      return day === schedule.day ? { periodStart: at(month - 1, 1), periodEnd: at(month, 0) } : null;
    default:
      return null;
  }
}
