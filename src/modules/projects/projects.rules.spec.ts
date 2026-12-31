import { BadRequestException } from '@nestjs/common';
import { assertDateRange, diffProject, isValidIsoDate, mergeProject, nextProgress } from './projects.rules';
import type { ProjectFields } from './projects.types';

const base: ProjectFields = {
  code: 'P-1',
  name: 'Proyecto',
  client: 'Cliente',
  owner: 'Responsable',
  ownerEmail: 'responsable@empresa.com',
  status: 'in_progress',
  progress: 10,
  startDate: '2026-10-02',
  endDate: '2026-11-30',
  description: 'Descripción',
};

describe('isValidIsoDate', () => {
  it.each(['2026-10-02', '2024-02-29'])('acepta %s', (value) => {
    expect(isValidIsoDate(value)).toBe(true);
  });

  it.each(['2026-13-01', '2026-02-30', '2025-02-29', '02/10/2026', '2026-1-2', ''])(
    'rechaza %p',
    (value) => {
      expect(isValidIsoDate(value)).toBe(false);
    },
  );
});

describe('assertDateRange', () => {
  it('acepta fin igual o posterior al inicio', () => {
    expect(() => assertDateRange('2026-10-02', '2026-10-02')).not.toThrow();
    expect(() => assertDateRange('2026-10-02', '2026-11-30')).not.toThrow();
  });

  it('rechaza fin anterior al inicio', () => {
    expect(() => assertDateRange('2026-11-30', '2026-10-02')).toThrow(BadRequestException);
  });

  it('rechaza fechas inexistentes', () => {
    expect(() => assertDateRange('2026-02-30', '2026-03-01')).toThrow(BadRequestException);
  });
});

describe('mergeProject', () => {
  it('conserva el estado actual si el patch viene vacío', () => {
    expect(mergeProject(base, {})).toEqual(base);
  });

  it('aplica solo los campos enviados', () => {
    expect(mergeProject(base, { name: 'Nuevo', progress: 0 })).toEqual({
      ...base,
      name: 'Nuevo',
      progress: 0,
    });
  });

  it('distingue "no enviado" (undefined) de "vaciar" (null) en la descripción', () => {
    expect(mergeProject(base, { description: undefined }).description).toBe('Descripción');
    expect(mergeProject(base, { description: null }).description).toBeNull();
  });

  it('aplica la misma distinción al correo del responsable', () => {
    expect(mergeProject(base, {}).ownerEmail).toBe('responsable@empresa.com');
    expect(mergeProject(base, { ownerEmail: 'otro@empresa.com' }).ownerEmail).toBe('otro@empresa.com');
    expect(mergeProject(base, { ownerEmail: null }).ownerEmail).toBeNull();
  });
});

describe('nextProgress', () => {
  const auto = { progress: 40, progressManual: false };
  const manual = { progress: 70, progressManual: true };

  it('sin cambios conserva el modo', () => {
    expect(nextProgress(auto, {})).toBeNull();
    expect(nextProgress(manual, {})).toBe(70);
  });

  it('escribir otro número lo fija; volver al automático lo quita', () => {
    expect(nextProgress(auto, { progress: 55 })).toBe(55);
    expect(nextProgress(manual, { progressManual: false, progress: 70 })).toBeNull();
    expect(nextProgress(manual, { progress: null })).toBeNull();
  });

  it('reenviar el calculado no lo fija, salvo que se pida', () => {
    expect(nextProgress(auto, { progress: 40 })).toBeNull();
    expect(nextProgress(auto, { progress: 40, progressManual: true })).toBe(40);
  });
});

describe('diffProject', () => {
  it('devuelve vacío si no hay cambios', () => {
    expect(diffProject(base, { ...base })).toEqual({});
  });

  it('detecta el cambio de correo, incluido vaciarlo', () => {
    expect(diffProject(base, { ...base, ownerEmail: null })).toEqual({
      ownerEmail: { from: 'responsable@empresa.com', to: null },
    });
  });

  it('registra origen y destino solo de lo que cambió', () => {
    const next = { ...base, status: 'completed' as const, progress: 100 };
    expect(diffProject(base, next)).toEqual({
      status: { from: 'in_progress', to: 'completed' },
      progress: { from: 10, to: 100 },
    });
  });
});
