/// Поток ИИ «5-го элемента» v2: перебор не подвешивает интерфейс.
import { chooseAction, type Level } from "./bot";
import type { Game } from "./engine";

const ctx = self as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage: (msg: unknown) => void };

ctx.onmessage = (e: MessageEvent<{ id: number; game: Omit<Game, "rand">; level: Level }>) => {
  const { id, game, level } = e.data;
  try {
    const g = { ...game, rand: Math.random } as Game;
    ctx.postMessage({ id, action: chooseAction(g, { level }) });
  } catch (err) {
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
