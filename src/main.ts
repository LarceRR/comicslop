import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger, PinoLogger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { json, static as serveStatic } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  app.use(json({ limit: '25mb' }));
  const config = app.get(ConfigService);
  const apiPath =
    '/' + config.getOrThrow<string>('API_PREFIX').split('/').filter(Boolean).join('/');
  const webRoot = join(__dirname, '../public');
  if (existsSync(webRoot)) {
    const staticFiles = serveStatic(webRoot, { index: false, fallthrough: true });
    app.use((request: Request, response: Response, next: NextFunction) => {
      if (
        request.path === apiPath ||
        request.path.startsWith(apiPath + '/') ||
        request.path.startsWith('/health/')
      )
        return next();
      staticFiles(request, response, next);
    });
    app.use((request: Request, response: Response, next: NextFunction) => {
      if (
        request.method !== 'GET' ||
        request.path === apiPath ||
        request.path.startsWith(apiPath + '/') ||
        request.path.startsWith('/health/')
      )
        return next();
      response.sendFile(join(webRoot, 'index.html'), (error?: Error) => {
        if (error) next(error);
      });
    });
  }
  const logger = await app.resolve(PinoLogger);

  app.useLogger(app.get(Logger));
  app.setGlobalPrefix(config.getOrThrow<string>('API_PREFIX'));
  app.enableCors({
    origin: config
      .getOrThrow<string>('CORS_ORIGINS')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableShutdownHooks();

  const port = config.getOrThrow<number>('PORT');
  const host = config.getOrThrow<string>('HOST');

  await app.listen(port, host);
  logger.info({ host, port }, 'comicslop API started');
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown startup error';
  process.stderr.write('Application bootstrap failed: ' + message + '\n');
  process.exitCode = 1;
});
