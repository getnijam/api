/**
 * Strict readers for instance configuration. A value that is set but malformed throws,
 * so a typo stops the API at boot instead of silently changing behaviour (for example
 * turning a limited instance into an unlimited one).
 */

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** The trimmed value of an env var, or null when it is unset or blank. */
export function envString(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw ? raw : null;
}

/** A positive integer, or null when unset. Anything else is a configuration error. */
export function envPositiveInt(name: string): number | null {
  const raw = envString(name);
  if (raw === null) return null;
  const n = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(n)) {
    throw new ConfigError(`${name} must be a positive integer, got "${raw}". Unset it for no limit.`);
  }
  return n;
}

/** `true` or `false`; unset means false. Anything else is a configuration error. */
export function envBoolean(name: string): boolean {
  const raw = envString(name);
  if (raw === null || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new ConfigError(`${name} must be "true" or "false", got "${raw}".`);
}
