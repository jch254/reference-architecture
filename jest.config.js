module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src/backend',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.ts$': ['ts-jest', {}],
  },
  testEnvironment: 'node',
  moduleDirectories: ['node_modules', '<rootDir>/../../'],
  setupFiles: ['<rootDir>/../../jest.setup.js'],
  // Every backend source file counts, loaded by a spec or not. Entry points,
  // Nest module wiring and type-only files hold no logic worth a unit test.
  collectCoverageFrom: [
    '**/*.ts',
    '!**/*.spec.ts',
    '!**/*.d.ts',
    '!main.ts',
    '!**/*.module.ts',
    '!**/*.types.ts',
  ],
  coverageDirectory: '<rootDir>/../../coverage',
  coverageReporters: ['text', 'text-summary', 'lcov'],
  // A floor a little under what the suite reaches, so a drop fails the run.
  coverageThreshold: {
    global: { statements: 93, branches: 88, functions: 94, lines: 93 },
  },
};
