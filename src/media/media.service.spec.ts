import { BadRequestException } from '@nestjs/common';
import { inspectImage } from './media.service';

describe('inspectImage', () => {
  it('reads dimensions from a PNG signature instead of trusting a filename', () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
      'base64',
    );
    expect(inspectImage(png)).toMatchObject({
      mimeType: 'image/png',
      width: 1,
      height: 1,
      extension: 'png',
    });
  });

  it('rejects arbitrary data and truncated image files', () => {
    expect(() => inspectImage(Buffer.from('not an image'))).toThrow(BadRequestException);
    expect(() => inspectImage(Buffer.from([137, 80, 78]))).toThrow(BadRequestException);
  });
});
