import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { OwnerAuthService } from './owner-auth.service';

export interface OwnerRequest extends Request {
  ownerSessionHash?: string;
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

@Injectable()
export class OwnerSessionGuard implements CanActivate {
  constructor(@Inject(OwnerAuthService) private readonly auth: OwnerAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<OwnerRequest>();
    const token = readCookie(request.headers.cookie, 'owner_session');
    const session = await this.auth.resolveSession(token);
    if (!session) throw new UnauthorizedException('Owner session is missing or expired');
    request.ownerSessionHash = session.tokenHash;
    return true;
  }
}

export function ownerSessionCookie(
  token: string,
  maxAgeSeconds: number,
  secure: boolean,
  path: string,
): string {
  return [
    'owner_session=' + encodeURIComponent(token),
    'Path=' + path,
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + String(maxAgeSeconds),
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function clearOwnerSessionCookie(secure: boolean, path: string): string {
  return [
    'owner_session=',
    'Path=' + path,
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}
