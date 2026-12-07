import { ConfigService } from '@nestjs/config';
import { FileUrlSigner } from './file-url-signer';

const signer = (secret = 'a'.repeat(40)) =>
  new FileUrlSigner(new ConfigService({ JWT_ACCESS_SECRET: secret, FILES_URL_TTL_SECONDS: 60 }));
const parse = (path: string) => {
  const url = new URL(`http://x/${path}`);
  return { exp: Number(url.searchParams.get('exp')), sig: url.searchParams.get('sig')! };
};
const ID = '11111111-1111-4111-8111-111111111111';

describe('FileUrlSigner', () => {
  const now = 1_700_000_000_000;

  it('acepta una firma vigente', () => {
    const { exp, sig } = parse(signer().sign(ID, now));
    expect(signer().verify(ID, exp, sig, now + 30_000)).toBe(true);
  });

  it('rechaza una firma expirada', () => {
    const { exp, sig } = parse(signer().sign(ID, now));
    expect(signer().verify(ID, exp, sig, now + 61_000)).toBe(false);
  });

  it('rechaza si cambia el archivo, la expiración o la firma', () => {
    const { exp, sig } = parse(signer().sign(ID, now));
    expect(signer().verify('22222222-2222-4222-8222-222222222222', exp, sig, now)).toBe(false);
    expect(signer().verify(ID, exp + 1000, sig, now)).toBe(false);
    expect(signer().verify(ID, exp, sig.replace(/.$/, (c) => (c === '0' ? '1' : '0')), now)).toBe(false);
    expect(signer().verify(ID, exp, 'no-es-hex', now)).toBe(false);
    expect(signer().verify(ID, NaN, sig, now)).toBe(false);
  });

  it('una firma emitida con otro secreto no vale', () => {
    const { exp, sig } = parse(signer('b'.repeat(40)).sign(ID, now));
    expect(signer().verify(ID, exp, sig, now)).toBe(false);
  });
});
