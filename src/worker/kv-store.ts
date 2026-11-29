// Workers KV backend of the Store interface (binding RISK_GATE_KV).
import type { Store } from "../service/store.ts";

export class KvStore implements Store {
  constructor(private readonly kv: KVNamespace) {}
  async get<T = unknown>(key: string): Promise<T | null> {
    return this.kv.get<T>(key, "json");
  }
  async put(key: string, value: unknown): Promise<void> {
    await this.kv.put(key, JSON.stringify(value));
  }
}
