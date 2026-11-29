// Filesystem backend of the Store interface. One JSON file per key under `dir` (`panel:latest` -> panel-latest.json, `panel:2026-11-20` ->
// panel-2026-11-20.json). Writes are atomic: a temp file in the same directory, then rename, so a reader never sees a half-written file and a
// crash leaves the previous value. Single writer process assumed (see README, "Deploy on Railway").
import { promises as fs } from "node:fs";
import * as path from "node:path";
import type { Store } from "../service/store.ts";

const KEY_RE = /^[A-Za-z0-9_-]+(:[A-Za-z0-9_-]+)*$/;

export class FsStore implements Store {
  constructor(readonly dir: string) {}

  private file(key: string): string {
    if (!KEY_RE.test(key)) throw new Error(`invalid store key: ${JSON.stringify(key)}`);
    return path.join(this.dir, `${key.replaceAll(":", "-")}.json`);
  }

  async get<T = unknown>(key: string): Promise<T | null> {
    let text: string;
    try {
      text = await fs.readFile(this.file(key), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return null; // a corrupt file reads as absent (and is replaced by the next write)
    }
  }

  async put(key: string, value: unknown): Promise<void> {
    const file = this.file(key);
    await fs.mkdir(this.dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(value), { mode: 0o644 });
      await fs.rename(tmp, file);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
  }
}
