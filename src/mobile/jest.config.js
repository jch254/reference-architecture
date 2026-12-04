module.exports = {
  preset: '@react-native/jest-preset',
  setupFiles: ['<rootDir>/jest.setup.js'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/__tests__/helpers'],
  collectCoverageFrom: ['App.tsx', 'src/**/*.{ts,tsx}', '!src/**/index.ts'],
  coverageReporters: ['text', 'text-summary', 'lcov'],
  // A floor a little under what the suite reaches, so a drop fails the run.
  coverageThreshold: {
    global: { statements: 97, branches: 87, functions: 97, lines: 97 },
  },
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native|@react-navigation|react-native-screens|react-native-safe-area-context)/)',
  ],
};
