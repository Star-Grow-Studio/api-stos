import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalFileStorage } from './local-file-storage';

describe('LocalFileStorage', () => {
  let dir: string;
  let storage: LocalFileStorage;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'files-'));
    storage = new LocalFileStorage(dir);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('guarda, lee y borra, y borrar dos veces no falla', async () => {
    await storage.put('t/p/a.png', Buffer.from('hola'));
    expect((await storage.read('t/p/a.png')).toString()).toBe('hola');
    await storage.remove('t/p/a.png');
    await expect(storage.read('t/p/a.png')).rejects.toThrow();
    await expect(storage.remove('t/p/a.png')).resolves.toBeUndefined();
  });

  it('no sobrescribe un archivo existente', async () => {
    await storage.put('a.png', Buffer.from('1'));
    await expect(storage.put('a.png', Buffer.from('2'))).rejects.toThrow();
  });

  it('rechaza claves que salen de la carpeta raíz', async () => {
    await expect(storage.put('../fuera.png', Buffer.from('x'))).rejects.toThrow('inválida');
    await expect(storage.read('/etc/passwd')).rejects.toThrow('inválida');
    await expect(storage.remove('a/../../x')).rejects.toThrow('inválida');
  });
});
