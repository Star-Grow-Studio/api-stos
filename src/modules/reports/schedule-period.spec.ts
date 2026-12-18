import { duePeriod } from './schedule-period';

const schedule = (frequency: 'off' | 'weekly' | 'biweekly' | 'monthly', day = 1) => ({
  frequency,
  day,
  format: 'PDF' as const,
  perProject: false,
});

describe('periodo de un informe programado', () => {
  it('semanal: los siete días anteriores, solo el día elegido', () => {
    // 2026-12-14 es lunes.
    expect(duePeriod(schedule('weekly', 1), '2026-12-14')).toEqual({ periodStart: '2026-12-07', periodEnd: '2026-12-13' });
    expect(duePeriod(schedule('weekly', 1), '2026-12-15')).toBeNull();
  });

  it('quincenal: el 16 y el 1, también al cambiar de año', () => {
    expect(duePeriod(schedule('biweekly'), '2026-12-16')).toEqual({ periodStart: '2026-12-01', periodEnd: '2026-12-15' });
    expect(duePeriod(schedule('biweekly'), '2027-01-01')).toEqual({ periodStart: '2026-12-16', periodEnd: '2026-12-31' });
  });

  it('mensual: el mes anterior completo', () => {
    expect(duePeriod(schedule('monthly', 5), '2026-03-05')).toEqual({ periodStart: '2026-02-01', periodEnd: '2026-02-28' });
  });

  it('sin programación no toca nunca', () => {
    expect(duePeriod(schedule('off'), '2026-12-01')).toBeNull();
  });
});
