/// Отдельный поток для ИИ: перебор не подвешивает интерфейс.
import { chooseMove, type BotInput } from "./ofcBot";

const ctx = self as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage: (msg: unknown) => void };

ctx.onmessage = (e: MessageEvent<{ id: number; input: BotInput }>) => {
  const { id, input } = e.data;
  try {
    ctx.postMessage({ id, move: chooseMove(input) });
  } catch (err) {
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
