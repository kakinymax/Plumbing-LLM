// Node 専用：data/ ディレクトリから読み込む。Workers では使わない。

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCatalog } from "./parse.js";
import type { Catalog } from "./schema.js";

export const DEFAULT_DATA_DIR = join(import.meta.dirname, "..", "..", "data");

export function loadCatalog(dir: string = DEFAULT_DATA_DIR): Catalog {
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  return parseCatalog({
    threads: read("threads.yaml"),
    parts: read("parts.yaml"),
    devices: read("devices.yaml"),
    faucets: read("faucets.yaml"),
    evidence: read("evidence.yaml"),
  });
}
