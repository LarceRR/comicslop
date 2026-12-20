const classDecorator = (): ClassDecorator => (target) => target;
const methodDecorator = (): MethodDecorator => () => undefined;
const parameterDecorator = (): ParameterDecorator => () => undefined;

export const Injectable = classDecorator;
export const Optional = (): ParameterDecorator => parameterDecorator();

export const Controller = (...args: unknown[]): ClassDecorator => {
  void args;
  return classDecorator();
};
export const Module = (metadata: unknown): ClassDecorator => {
  void metadata;
  return classDecorator();
};
export const UseGuards = (...guards: unknown[]): ClassDecorator & MethodDecorator => {
  void guards;
  return (() => undefined) as ClassDecorator & MethodDecorator;
};
export const Inject = (token: unknown): ParameterDecorator & PropertyDecorator => {
  void token;
  return (() => undefined) as ParameterDecorator & PropertyDecorator;
};
export const Get = (...args: unknown[]): MethodDecorator => {
  void args;
  return methodDecorator();
};
export const Post = (...args: unknown[]): MethodDecorator => {
  void args;
  return methodDecorator();
};
export const Patch = (...args: unknown[]): MethodDecorator => {
  void args;
  return methodDecorator();
};
export const Delete = (...args: unknown[]): MethodDecorator => {
  void args;
  return methodDecorator();
};
export const Body = (...args: unknown[]): ParameterDecorator => {
  void args;
  return parameterDecorator();
};
export const Req = (...args: unknown[]): ParameterDecorator => {
  void args;
  return parameterDecorator();
};
export const Res = (...args: unknown[]): ParameterDecorator => {
  void args;
  return parameterDecorator();
};
export const Query = (...args: unknown[]): ParameterDecorator => {
  void args;
  return parameterDecorator();
};
export const Param = (...args: unknown[]): ParameterDecorator => {
  void args;
  return parameterDecorator();
};
export const Headers = (...args: unknown[]): ParameterDecorator => {
  void args;
  return parameterDecorator();
};

export enum HttpStatus {
  BAD_REQUEST = 400,
  UNAUTHORIZED = 401,
  FORBIDDEN = 403,
  NOT_FOUND = 404,
  CONFLICT = 409,
  TOO_MANY_REQUESTS = 429,
  PAYLOAD_TOO_LARGE = 413,
  INTERNAL_SERVER_ERROR = 500,
  SERVICE_UNAVAILABLE = 503,
}

export class HttpException extends Error {
  constructor(
    response: string | Record<string, unknown>,
    private readonly statusCode: number,
  ) {
    super(
      typeof response === 'string'
        ? response
        : typeof response.message === 'string'
          ? response.message
          : 'HTTP exception',
    );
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
export class PayloadTooLargeException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Payload too large') {
    super(message, HttpStatus.PAYLOAD_TOO_LARGE);
    this.name = 'PayloadTooLargeException';
  }
}
export class ServiceUnavailableException extends HttpException {
  constructor(message: string | Record<string, unknown> = 'Service unavailable') {
    super(message, HttpStatus.SERVICE_UNAVAILABLE);
    this.name = 'ServiceUnavailableException';
  }
}
export class ParseUUIDPipe {
  constructor(options?: unknown) {
    void options;
  }
}
export class ValidationPipe {
  constructor(options?: unknown) {
    void options;
  }
}
