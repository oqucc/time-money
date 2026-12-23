import { IdbCredentialStorage, MemoryCredentialStorage, type Credential, type CredentialStorage } from "@icp-sdk/auth/client";
import type { ECDSAKeyIdentity } from "@icp-sdk/core/identity";

/** Исправное хранилище отвечает за миллисекунды; 5 секунд — это уже зависание. */
const IDB_TIMEOUT_MS = 5_000;

/**
 * Ключи входа в IndexedDB, а если она не отвечает — в памяти страницы.
 *
 * Запрос к IndexedDB может не завершиться никогда, без ошибки (заблокированная или
 * повреждённая база профиля, зависшая вкладка), и библиотека входа ждёт его вечно.
 * В памяти ключ живёт до перезагрузки страницы: войти придётся заново, но вход
 * работает. На диск ключ другим путём не пишется — приватная часть не извлекаема.
 */
export class ResilientCredentialStorage implements CredentialStorage<ECDSAKeyIdentity> {
  #idb = new IdbCredentialStorage();
  #memory = new MemoryCredentialStorage();
  #failed = false;
  #onFallback = new Set<() => void>();

  get shared() {
    return !this.#failed;
  }
  get durable() {
    return !this.#failed;
  }

  /** Сообщить (сразу или позже), что вход не сохранится после перезагрузки. */
  onFallback(listener: () => void): () => void {
    this.#onFallback.add(listener);
    if (this.#failed) listener();
    return () => void this.#onFallback.delete(listener);
  }

  create(): Promise<ECDSAKeyIdentity> {
    return this.#idb.create();
  }

  get(slot: string): Promise<Credential<ECDSAKeyIdentity> | null> {
    return this.#run((s) => s.get(slot));
  }

  // Пишем и в память: если IndexedDB зависнет позже, ключ этой страницы не потеряется.
  async set(slot: string, credential: Credential<ECDSAKeyIdentity>): Promise<void> {
    await this.#memory.set(slot, credential);
    await this.#run((s) => s.set(slot, credential));
  }

  async remove(slot: string): Promise<void> {
    await this.#memory.remove(slot);
    await this.#run((s) => s.remove(slot));
  }

  async #run<T>(op: (s: CredentialStorage<ECDSAKeyIdentity>) => Promise<T>): Promise<T> {
    if (this.#failed) return op(this.#memory);
    const HUNG = Symbol();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        op(this.#idb),
        new Promise<typeof HUNG>((resolve) => (timer = setTimeout(() => resolve(HUNG), IDB_TIMEOUT_MS))),
      ]);
      if (result !== HUNG) return result as T;
      console.warn("IndexedDB не отвечает, ключ входа хранится в памяти страницы");
    } catch (e) {
      console.warn("IndexedDB недоступна, ключ входа хранится в памяти страницы", e);
    } finally {
      clearTimeout(timer);
    }
    if (!this.#failed) {
      this.#failed = true;
      for (const listener of this.#onFallback) listener();
    }
    return op(this.#memory);
  }
}
