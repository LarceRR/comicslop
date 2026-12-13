import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export interface StoredMedia {
  key: string;
  driver: 'local' | 'r2';
}

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmac(key: Buffer, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest();
}

function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase(),
  );
}

function signingKey(secret: string, date: string, region: string): Buffer {
  const dateKey = hmac(Buffer.from('AWS4' + secret), date);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, 's3');
  return hmac(serviceKey, 'aws4_request');
}

function resolveLocalPath(root: string, key: string): string {
  const segments = key.split('/');
  if (
    !key ||
    key.includes('\\') ||
    key.includes(':') ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error('Invalid media storage key');
  }

  const destination = resolve(root, key);
  const relativePath = relative(root, destination);
  if (
    !relativePath ||
    relativePath === '..' ||
    relativePath.startsWith('..' + sep) ||
    isAbsolute(relativePath)
  ) {
    throw new Error('Invalid media storage key');
  }
  return destination;
}

@Injectable()
export class MediaStorageService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  get driver(): 'local' | 'r2' {
    return this.config.get<'local' | 'r2'>('MEDIA_DRIVER', 'local');
  }

  async put(key: string, bytes: Buffer, mimeType: string): Promise<StoredMedia> {
    if (this.driver === 'local') {
      const root = resolve(this.config.get<string>('MEDIA_LOCAL_DIR', './var/media'));
      const destination = resolveLocalPath(root, key);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, bytes, { flag: 'wx' });
      return { key, driver: 'local' };
    }
    await this.r2Request('PUT', key, bytes, mimeType);
    return { key, driver: 'r2' };
  }

  async get(key: string, driver: 'local' | 'r2'): Promise<Buffer> {
    if (driver === 'local') {
      const root = resolve(this.config.get<string>('MEDIA_LOCAL_DIR', './var/media'));
      const file = resolveLocalPath(root, key);
      return readFile(file);
    }
    const response = await this.r2Request('GET', key);
    return Buffer.from(await response.arrayBuffer());
  }

  async remove(key: string, driver: 'local' | 'r2'): Promise<void> {
    if (driver === 'local') {
      const root = resolve(this.config.get<string>('MEDIA_LOCAL_DIR', './var/media'));
      const file = resolveLocalPath(root, key);
      await rm(file, { force: true });
      return;
    }
    await this.r2Request('DELETE', key);
  }

  async publicUrl(assetId: string, key: string, driver: 'local' | 'r2'): Promise<string> {
    const publicBase = this.config.get<string>('MEDIA_PUBLIC_BASE_URL');
    if (publicBase) {
      if (driver === 'r2') {
        return publicBase.replace(/\/$/, '') + '/' + key.split('/').map(awsEncode).join('/');
      }
      const expires = Math.floor(Date.now() / 1000) + 48 * 60 * 60;
      const signature = this.signLocalUrl(assetId, expires);
      const base = publicBase.replace(/\/$/, '');
      return (
        base +
        '/media/public/' +
        assetId +
        '?expires=' +
        String(expires) +
        '&signature=' +
        signature
      );
    }
    if (driver === 'r2') return this.presignedGetUrl(key, 72 * 60 * 60);
    throw new ServiceUnavailableException(
      'Set MEDIA_PUBLIC_BASE_URL to an externally reachable HTTPS URL before publishing local media',
    );
  }

  verifyLocalUrl(assetId: string, expires: number, signature: string): boolean {
    if (
      !Number.isSafeInteger(expires) ||
      expires <= Math.floor(Date.now() / 1000) ||
      expires > Math.floor(Date.now() / 1000) + 48 * 60 * 60 + 60
    )
      return false;
    const expected = Buffer.from(this.signLocalUrl(assetId, expires), 'hex');
    let actual: Buffer;
    try {
      actual = Buffer.from(signature, 'hex');
    } catch {
      return false;
    }
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  private signLocalUrl(assetId: string, expires: number): string {
    const encodedKey = this.config.get<string>('TOKEN_ENCRYPTION_KEY');
    if (!encodedKey)
      throw new ServiceUnavailableException(
        'TOKEN_ENCRYPTION_KEY is required for public media URLs',
      );
    const key = Buffer.from(encodedKey, 'base64');
    if (key.length !== 32)
      throw new ServiceUnavailableException('TOKEN_ENCRYPTION_KEY must be 32 bytes');
    return hmac(key, assetId + ':' + String(expires)).toString('hex');
  }

  private async r2Request(
    method: 'PUT' | 'GET' | 'DELETE',
    key: string,
    body?: Buffer,
    contentType = 'application/octet-stream',
  ): Promise<Response> {
    const endpointValue = this.config.get<string>('R2_ENDPOINT');
    const bucket = this.config.get<string>('R2_BUCKET');
    const accessKey = this.config.get<string>('R2_ACCESS_KEY_ID');
    const secretKey = this.config.get<string>('R2_SECRET_ACCESS_KEY');
    const region = this.config.get<string>('R2_REGION', 'auto');
    if (!endpointValue || !bucket || !accessKey || !secretKey) {
      throw new ServiceUnavailableException(
        'R2 storage is selected but its endpoint, bucket or credentials are missing',
      );
    }
    const endpoint = new URL(endpointValue);
    const path = '/' + [bucket, ...key.split('/')].map(awsEncode).join('/');
    const url = new URL(endpoint.origin + path);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = body ? sha256(body) : sha256('');
    const canonicalHeaders =
      (method === 'PUT' ? 'content-type:' + contentType + '\n' : '') +
      'host:' +
      url.host +
      '\n' +
      'x-amz-content-sha256:' +
      payloadHash +
      '\n' +
      'x-amz-date:' +
      amzDate +
      '\n';
    const signedHeaders =
      method === 'PUT'
        ? 'content-type;host;x-amz-content-sha256;x-amz-date'
        : 'host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = [
      method,
      url.pathname,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');
    const scope = dateStamp + '/' + region + '/s3/aws4_request';
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
    const signature = hmac(signingKey(secretKey, dateStamp, region), stringToSign).toString('hex');
    const authorization =
      'AWS4-HMAC-SHA256 Credential=' +
      accessKey +
      '/' +
      scope +
      ', SignedHeaders=' +
      signedHeaders +
      ', Signature=' +
      signature;
    const headers: Record<string, string> = {
      Authorization: authorization,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
    };
    if (method === 'PUT') headers['Content-Type'] = contentType;
    const response = await fetch(url, {
      method,
      headers,
      body: method === 'PUT' ? (body as unknown as BodyInit) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok && !(method === 'DELETE' && response.status === 404)) {
      const errorBody = await response.text().catch(() => '');
      const code = errorBody.match(/<Code>\s*([^<]+)\s*<\/Code>/i)?.[1]?.trim();
      const safeCode = code && /^[A-Za-z0-9._-]{1,80}$/.test(code) ? ' (' + code + ')' : '';
      throw new Error('R2 storage request failed with HTTP ' + String(response.status) + safeCode);
    }
    return response;
  }

  private presignedGetUrl(key: string, expiresSeconds: number): string {
    const endpointValue = this.config.get<string>('R2_ENDPOINT');
    const bucket = this.config.get<string>('R2_BUCKET');
    const accessKey = this.config.get<string>('R2_ACCESS_KEY_ID');
    const secretKey = this.config.get<string>('R2_SECRET_ACCESS_KEY');
    const region = this.config.get<string>('R2_REGION', 'auto');
    if (!endpointValue || !bucket || !accessKey || !secretKey) {
      throw new ServiceUnavailableException(
        'R2 storage is selected but its credentials are missing',
      );
    }
    const endpoint = new URL(endpointValue);
    const path = '/' + [bucket, ...key.split('/')].map(awsEncode).join('/');
    const url = new URL(endpoint.origin + path);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const scope = dateStamp + '/' + region + '/s3/aws4_request';
    const params: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', accessKey + '/' + scope],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(expiresSeconds)],
      ['X-Amz-SignedHeaders', 'host'],
    ];
    const canonicalQuery = params
      .slice()
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, value]) => awsEncode(name) + '=' + awsEncode(value))
      .join('&');
    const canonicalRequest = [
      'GET',
      url.pathname,
      canonicalQuery,
      'host:' + url.host + '\n',
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
    const signature = hmac(signingKey(secretKey, dateStamp, region), stringToSign).toString('hex');
    return url.toString() + '?' + canonicalQuery + '&X-Amz-Signature=' + signature;
  }
}
