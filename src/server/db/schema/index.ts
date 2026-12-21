// The Drizzle schema of Phase 1 (plan §6.2), with the Better Auth tables of M02 (auth_*) and
// without media_asset (Phase 2). drizzle.config.ts points drizzle-kit at this file.

export * from './auth';
export * from './billing';
export * from './common';
export * from './entitlements';
export * from './events';
export * from './evidence';
export * from './geography';
export * from './governance';
export * from './identity';
export * from './lineage';
export * from './naming';
export * from './organization-tools';
export * from './organizations';
export * from './passport';
export * from './persons';
export * from './bibliography';
export * from './records';
export * from './schools';
export * from './system';
export * from './trial-lessons';
export * from './views';
