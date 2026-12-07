type DecoratorTarget = object | Function;
type AnyDecorator = (...args: unknown[]) => unknown;

const classDecorator = (): ClassDecorator => (target) => target;
const methodDecorator = (): MethodDecorator => () => undefined;
const parameterDecorator = (): ParameterDecorator => () => undefined;

export const Injectable = classDecorator;
export const Controller = (..._args: unknown[]): ClassDecorator => classDecorator();
export const Module = (_metadata: unknown): ClassDecorator => classDecorator();
export const UseGuards = (..._guards: unknown[]): ClassDecorator & MethodDecorator => {
  const decorator = (() => undefined) as ClassDecorator & MethodDecorator;
  return decorator;
};
export const Inject = (_token: unknown): ParameterDecorator & PropertyDecorator => {
  return (() => undefined) as ParameterDecorator & PropertyDecorator;
};
export const Get = (..._args: unknown[]): MethodDecorator => methodDecorator();
export const Post = (..._args: unknown[]): MethodDecorator => methodDecorator();
export const Patch = (..._args: unknown[]): MethodDecorator => methodDecorator();
export const Delete = (..._args: unknown[]): MethodDecorator => methodDecorator();
export const Body = (..._args: unknown[]): ParameterDecorator => parameterDecorator();
export const Req = (..._args: unknown[]): ParameterDecorator => parameterDecorator();
export const Res = (..._args: unknown[]): ParameterDecorator => parameterDecorator();
export const Query = (..._args: unknown[]): ParameterDecorator => parameterDecorator();
export const Param = (..._args: unknown[]): ParameterDecorator => parameterDecorator();
export const Headers = (..._args: unknown[]): ParameterDecorator => parameterDecorator();

export enum HttpStatus {
  BAD_REQUEST = 400,
  UNAUTHORIZED = 401,
  FORBIDDEN = 403,
  NOT_FOUND = 404,
  CONFLICT = 409,
  TOO_MANY_REQUESTS = 429,
  INTERNAL_SERVER_ERROR = 500,
  SERVICE_UNAVAILABLE = 503,
}

export class HttpException extends Error {
  constructor(
    response: string | Record<string, unknown>,
    private readonly statusCode: number,
  ) {
    super(typeof response === 'string'
      ? response
      : typeof response.message === 'string'
        ? response.message
        : 'HTTP exception');
    this.name = 'HttpException';
  }

  getStatus(): number {
    return this.statusCode;
  }
}

export class BadRequestException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Bad request') {
    super(message, HttpStatus.BAD_REQUEST);
    this.name = 'BadRequestException';
  }
}
export class UnauthorizedException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Unauthorized') {
    super(message, HttpStatus.UNAUTHORIZED);
    this.name = 'UnauthorizedException';
  }
}
export class ForbiddenException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Forbidden') {
    super(message, HttpStatus.FORBIDDEN);
    this.name = 'ForbiddenException';
  }
}
export class NotFoundException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Not found') {
    super(message, HttpStatus.NOT_FOUND);
    this.name = 'NotFoundException';
  }
}
export class ConflictException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Conflict') {
    super(message, HttpStatus.CONFLICT);
    this.name = 'ConflictException';
  }
}
export class TooManyRequestsException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Too many requests') {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
    this.name = 'TooManyRequestsException';
  }
}
export class ServiceUnavailableException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Service unavailable') {
    super(message, HttpStatus.SERVICE_UNAVAILABLE);
    this.name = 'ServiceUnavailableException';
  }
}
export class ParseUUIDPipe {
  constructor(_options?: unknown) {}
}
export class ValidationPipe {
  constructor(_options?: unknown) {}
}
