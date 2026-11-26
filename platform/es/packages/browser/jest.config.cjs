module.exports = {
  displayName: '@bitdrift/browser',
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/test/support/regex-worker.cjs'],
  testMatch: ['<rootDir>/test/**/*.spec.ts'],
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: {
          target: 'ES2020',
          module: 'CommonJS',
          moduleResolution: 'Node',
          lib: ['ES2020', 'DOM'],
          isolatedModules: true,
        },
      },
    ],
  },
};
