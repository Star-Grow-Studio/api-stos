import { detectImageMime } from './image-sniffer';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')]);

describe('detectImageMime', () => {
  it('reconoce PNG, JPEG y WEBP por su firma', () => {
    expect(detectImageMime(png)).toBe('image/png');
    expect(detectImageMime(jpeg)).toBe('image/jpeg');
    expect(detectImageMime(webp)).toBe('image/webp');
  });

  it('rechaza lo que no es una imagen admitida, aunque lo parezca por el nombre', () => {
    expect(detectImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectImageMime(Buffer.from('GIF89a......'))).toBeNull();
    expect(detectImageMime(Buffer.from('<?php echo 1; ?>'))).toBeNull();
    expect(detectImageMime(Buffer.from('RIFF....WAVEfmt '))).toBeNull();
  });

  it('no falla con buffers vacíos o truncados', () => {
    expect(detectImageMime(Buffer.alloc(0))).toBeNull();
    expect(detectImageMime(Buffer.from([0x89, 0x50]))).toBeNull();
  });
});
