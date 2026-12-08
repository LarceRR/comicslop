/** @type {import('jest').Config} */
const baseConfig = require('./jest.config.cjs');

module.exports = {
  ...baseConfig,
  roots: ['<rootDir>/test'],
  testRegex: '.*\\.integration\\.spec\\.ts$',
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
  moduleNameMapper: {
    '^@nestjs/common
  collectCoverage: false,
};
: '<rootDir>/test/mocks/nest-common.ts',
    '^@nestjs/config
  collectCoverage: false,
};
: '<rootDir>/test/mocks/nest-config.ts',
  },
  collectCoverage: false,
};
