import { useState, useEffect, useMemo, useCallback } from "react";

export interface DynamicWijkOption {
  slug: string;
  naam: string;
  type?: string;
}

export function groupWijkenByType(wijken: DynamicWijkOption[]) {
  const stadswijken: DynamicWijkOption[] = [];
  const dorpenEnKernen: DynamicWijkOption[] = [];
  const overig: DynamicWijkOption[] = [];

  for (const w of wijken) {
    const t = String(w.type || "").trim().toLowerCase();
    if (t === "wijk" || t.includes("wijk")) {
      stadswijken.push(w);
    } else if (t === "kern" || t === "dorp" || t.includes("kern") || t.includes("dorp") || t === "buurtschap") {
      dorpenEnKernen.push(w);
    } else {
      overig.push(w);
    }
  }

  return { stadswijken, dorpenEnKernen, overig };
}

export function useDynamicWijken() {
  const [wijken, setWijken] = useState<DynamicWijkOption[]>([]);
  const [loading, setLoading] = useState(true);

  const loadWijken = useCallback(() => {
    fetch("/api/wijken")
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        const list = Array.isArray(data)
          ? data
          : Array.isArray(data?.wijken)
          ? data.wijken
          : [];
        setWijken(
          list
            .filter((item: any) => item && item.slug && item.naam)
            .map((item: any) => ({
              slug: String(item.slug),
              naam: String(item.naam),
              type: item.type ? String(item.type) : "Wijk",
            }))
        );
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadWijken();
    const handleRefresh = () => loadWijken();
    window.addEventListener("party-wijken-updated", handleRefresh);
    window.addEventListener("party-settings-updated", handleRefresh);
    return () => {
      window.removeEventListener("party-wijken-updated", handleRefresh);
      window.removeEventListener("party-settings-updated", handleRefresh);
    };
  }, [loadWijken]);

  const grouped = useMemo(() => groupWijkenByType(wijken), [wijken]);

  return {
    wijken,
    ...grouped,
    loading,
    refresh: loadWijken,
  };
}
