// This example lives inside the SDK's repository, which has its own lockfile; pin the project
// root here so Next.js doesn't pick the repository's. Your own app doesn't need this.
const root = import.meta.dirname;

export default { outputFileTracingRoot: root, turbopack: { root } };
