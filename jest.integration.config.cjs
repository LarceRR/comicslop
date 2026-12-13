/** @type {import('jest').Config} */
const baseConfig = require('./jest.config.cjs');

module.exports = {
  ...baseConfig,
  roots: ['<rootDir>/test'],
  testRegex: '.*\\.integration\\.spec\\.ts$',
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
  moduleNameMapper: {
    '^@nestjs/common$': '<rootDir>/test/mocks/nest-common.ts',
    '^@nestjs/config$': '<rootDir>/test/mocks/nest-config.ts',
  },
  collectCoverage: false,
};
