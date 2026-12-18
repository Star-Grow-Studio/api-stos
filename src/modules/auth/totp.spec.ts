import { base32Encode, codeAt, matchStep } from './totp';

describe('TOTP', () => {
  // Vector de prueba del RFC 6238 (SHA-1), recortado a seis dígitos.
  const secret = base32Encode(Buffer.from('12345678901234567890'));

  it('calcula los códigos del estándar', () => {
    expect(codeAt(secret, Math.floor(59 / 30))).toBe('287082');
    expect(codeAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
  });

  it('acepta un paso de desfase y nada más', () => {
    expect(matchStep(secret, '287082', 59_000)).toBe(1);
    expect(matchStep(secret, '287082', 89_000)).toBe(1);
    expect(matchStep(secret, '287082', 125_000)).toBeNull();
    expect(matchStep(secret, 'abc', 59_000)).toBeNull();
  });
});
