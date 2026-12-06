interface ProcessLike {
  env?: Record<string, string | undefined>;
  versions?: { node?: string };
}

/** `process`, where the runtime has one (Node, Bun, Deno, Vercel Edge), read without referencing the global directly. */
export function processLike(): ProcessLike | undefined {
  return (globalThis as { process?: ProcessLike }).process;
}

/** Reads an environment variable. Never throws, even where reading it needs a permission (Deno). */
export function readEnv(name: string): string | undefined {
  try {
    const value = processLike()?.env?.[name];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}
