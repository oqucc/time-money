/// Поток ИИ «Медового боя»: перебор не подвешивает интерфейс.
import { chooseMove, type Level } from "./bot";
import type { Game } from "./engine";

const ctx = self as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage: (msg: unknown) => void };

ctx.onmessage = (e: MessageEvent<{ id: number; game: Omit<Game, "rand">; level: Level }>) => {
  const { id, game, level } = e.data;
  try {
    const g = { ...game, rand: Math.random } as Game;
    ctx.postMessage({ id, move: chooseMove(g, { level }) });
  } catch (err) {
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
