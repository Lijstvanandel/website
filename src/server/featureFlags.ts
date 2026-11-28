export interface ModuleFeatureFlags {
  podcasts: boolean;
  newsletter: boolean;
  ssoDataproducts: boolean;
  councilAuditLogs: boolean;
  googlePreferredSource: boolean;
}

export function parseEnvFlag(value: string | undefined, defaultValue = true): boolean {
  if (value === undefined || value === null) return defaultValue;
  const trimmed = String(value).trim().toLowerCase();
  if (!trimmed) return defaultValue;
  if (trimmed === "0" || trimmed === "false" || trimmed === "no" || trimmed === "off") {
    return false;
  }
  if (trimmed === "1" || trimmed === "true" || trimmed === "yes" || trimmed === "on") {
    return true;
  }
  return defaultValue;
}

export function getFeatureFlags(): ModuleFeatureFlags {
  return {
    podcasts: parseEnvFlag(process.env.ENABLE_PODCASTS, true),
    newsletter: parseEnvFlag(process.env.ENABLE_NEWSLETTER, true),
    ssoDataproducts: parseEnvFlag(process.env.ENABLE_SSO_DATAPRODUCTS, true),
    councilAuditLogs: parseEnvFlag(process.env.ENABLE_COUNCIL_AUDIT_LOGS, true),
    googlePreferredSource: parseEnvFlag(process.env.ENABLE_GOOGLE_PREFERRED_SOURCE, true),
  };
}
