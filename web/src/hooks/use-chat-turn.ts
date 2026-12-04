import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { keys } from "@/hooks/queries";
import { post } from "@/lib/api";
import type { PendingAttachment } from "@/lib/attachments";
import { applyEvent, type LiveTurn } from "@/lib/chat-turn";
import { postSse } from "@/lib/sse";
import type { ChatMessage } from "@/lib/types";

/** The turn being streamed from a bot: sending, interrupting, stopping and the live state the chat renders. */
export function useChatTurn(name: string) {
  const qc = useQueryClient();
  const [live, setLive] = useState<LiveTurn | null>(null);
  const currentTurn = useRef<Promise<void>>(Promise.resolve());
  const liveRunId = useRef<string | undefined>(undefined);
  const streamAbort = useRef<AbortController | null>(null);
  const streaming = live !== null && !live.error;
  useEffect(() => () => streamAbort.current?.abort(), []);

  async function stream(message: string, attachments: PendingAttachment[]) {
    let turn: LiveTurn = { user: message, attachments, reply: "", tools: [], historyCount: qc.getQueryData<ChatMessage[]>(keys.messages(name))?.length ?? 0 };
    setLive(turn);
    liveRunId.current = undefined;
    const abort = new AbortController();
    streamAbort.current = abort;
    try {
      const body = { message, attachments: attachments.map(({ name, type, data }) => ({ name, type, data })) };
      for await (const { event, data } of postSse(`/api/bots/${name}/chat`, body, abort.signal)) {
        turn = applyEvent(turn, event, data);
        liveRunId.current = turn.runId;
        setLive(turn);
      }
      if (turn.error) return;
      await qc.invalidateQueries({ queryKey: keys.messages(name) });
      qc.invalidateQueries({ queryKey: keys.bots });
      qc.invalidateQueries({ queryKey: keys.ledger });
      setLive(null);
    } catch (err) {
      if (abort.signal.aborted) {
        setLive(null);
        await qc.invalidateQueries({ queryKey: keys.messages(name) });
      } else setLive({ ...turn, error: (err as Error).message });
    } finally {
      if (streamAbort.current === abort) streamAbort.current = null;
    }
  }

  /** Before Hermes starts the run (queued behind another turn) there's no run to stop: dropping the request cancels it. */
  async function stop() {
    const runId = liveRunId.current;
    if (!runId) {
      streamAbort.current?.abort();
      return;
    }
    await post(`/api/bots/${name}/runs/${runId}/stop`).catch((err: Error) => toast.error(err.message));
  }

  /** Iván's new message outranks the bot's current turn, as with a colleague: stop it, then send. */
  async function send(message: string, attachments: PendingAttachment[]) {
    if (streaming) {
      await stop();
      await currentTurn.current;
      await qc.invalidateQueries({ queryKey: keys.messages(name) });
    }
    const turnDone = stream(message, attachments);
    currentTurn.current = turnDone;
    await turnDone;
  }

  return { live, streaming, send, stop, approvalAnswered: () => setLive((l) => (l ? { ...l, approval: undefined } : l)) };
}
