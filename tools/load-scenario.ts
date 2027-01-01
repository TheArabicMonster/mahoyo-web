import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lex } from "../src/kag/lexer.js";
import { parse } from "../src/kag/parser.js";
import type { ParsedScript } from "../src/kag/types.js";

export async function loadScenario(assetsDir: string, storage: string): Promise<ParsedScript | null> {
  for (const name of [storage, `${storage}.ks`, `${storage}.KS`]) {
    const path = join(assetsDir, "scenario", name);
    if (!existsSync(path)) continue;
    return parse(lex(readFileSync(path, "utf-8")));
  }
  return null;
}
