import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import "@testing-library/jest-dom";

if (typeof window !== "undefined") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
    }),
  });
}

// Tests schrijven naar de database en de kluis. Gebruik daarvoor altijd een tijdelijke map,
// zodat `npm test` of `npm run deploy` op de server nooit de echte gegevens aanraakt.
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "osl-test-"));
process.env.DATABASE_PATH = path.join(testDataDir, "database.sqlite");
process.env.CRM_VAULT_DATABASE_PATH = path.join(testDataDir, "vault_crm_sensitive.sqlite");
afterAll(() => fs.rmSync(testDataDir, { recursive: true, force: true }));
