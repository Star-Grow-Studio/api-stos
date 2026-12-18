import { distanceMeters } from './geo';

describe('distanceMeters', () => {
  it('mide metros entre coordenadas cercanas', () => {
    expect(distanceMeters(4.6, -74.08, 4.6, -74.08)).toBe(0);
    // 0,001° de latitud son unos 111 m.
    expect(distanceMeters(4.6, -74.08, 4.601, -74.08)).toBeCloseTo(111, 0);
  });
});
