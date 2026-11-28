import { useEffect, useState } from "react";
import { getInitialPublicSnapshot } from "./publicSnapshotClient";

export interface ModuleFeatureFlags {
  podcasts: boolean;
  newsletter: boolean;
  ssoDataproducts: boolean;
  councilAuditLogs: boolean;
  googlePreferredSource: boolean;
}

export const DEFAULT_FEATURE_FLAGS: ModuleFeatureFlags = {
  podcasts: true,
  newsletter: true,
  ssoDataproducts: true,
  councilAuditLogs: true,
  googlePreferredSource: true,
};

let latestFeatureFlags: ModuleFeatureFlags | null = null;

export function getInitialFeatureFlags(): ModuleFeatureFlags {
  if (latestFeatureFlags) {
    return latestFeatureFlags;
  }
  const snap = getInitialPublicSnapshot();
  if (snap?.features) {
    return {
      podcasts: snap.features.podcasts !== false,
      newsletter: snap.features.newsletter !== false,
      ssoDataproducts: snap.features.ssoDataproducts !== false,
      councilAuditLogs: snap.features.councilAuditLogs !== false,
      googlePreferredSource: snap.features.googlePreferredSource !== false,
    };
  }
  return DEFAULT_FEATURE_FLAGS;
}

export function useFeatureFlags(): ModuleFeatureFlags {
  const [flags, setFlags] = useState<ModuleFeatureFlags>(() => getInitialFeatureFlags());

  useEffect(() => {
    let active = true;
    fetch("/api/features", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json().catch(() => null) : null))
      .then((data) => {
        if (!active || !data || typeof data !== "object") return;
        const next: ModuleFeatureFlags = {
          podcasts: data.podcasts !== false,
          newsletter: data.newsletter !== false,
          ssoDataproducts: data.ssoDataproducts !== false,
          councilAuditLogs: data.councilAuditLogs !== false,
          googlePreferredSource: data.googlePreferredSource !== false,
        };
        latestFeatureFlags = next;
        setFlags(next);
      })
      .catch(() => {
        // Ignore network errors and keep snapshot defaults
      });
    return () => {
      active = false;
    };
  }, []);

  return flags;
}
