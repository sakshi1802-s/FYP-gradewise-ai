/**
 * @gradewise/shared — the single source of truth for API contracts.
 * Both the Express API and the React client import these schemas and types.
 * Change a contract here first; never redefine these shapes elsewhere.
 */
export * from './common';
export * from './auth';
export * from './assessment';
export * from './submission';
export * from './evaluation';
export * from './reports';
export * from './htr';
export * from './students';
