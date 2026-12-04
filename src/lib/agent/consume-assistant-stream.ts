export type StreamStep = {
  signal: AbortSignal;
  dispose: () => void;
  /** Stop this step without aborting the parent run (user Stop). */
  stop: () => void;
};

export type ConsumeAssistantStreamResult = {
  text: string;
  /** True when the parent (user Stop) abort fired. */
  userAborted: boolean;
};

type ConsumeOpts = {
  textStream: AsyncIterable<string>;
  /** Resolves when provider metadata / delayed errors are ready. */
  response: PromiseLike<unknown>;
  step: StreamStep;
  /** Global agent abort (user Stop). */
  parentSignal: AbortSignal;
  onText?: (full: string) => void;
  /**
   * When this returns true, stop reading and abort this step.
   * The parent run stays alive. The text collected so far is returned.
   */
  shouldStop?: (full: string) => boolean;
};

function isAbortError(e: unknown): boolean {
  return (
    (e instanceof DOMException && e.name === 'AbortError') ||
    (e instanceof Error && e.name === 'AbortError')
  );
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

/** Reject when `signal` aborts (immediately if already aborted). */
function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}

/**
 * Per-step abort linked to the parent agent signal (user Stop propagates).
 */
export function createStreamStep(parentSignal: AbortSignal): StreamStep {
  const stepAbort = new AbortController();

  const onParentAbort = () => {
    stepAbort.abort();
  };
  if (parentSignal.aborted) {
    stepAbort.abort();
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  return {
    get signal() {
      return stepAbort.signal;
    },
    stop() {
      stepAbort.abort();
    },
    dispose() {
      parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

/**
 * Consume an assistant text stream until completion, a real stream error, or
 * the user's Stop action. There is deliberately no client-side time limit:
 * the i-coder proxy emits deterministic phase heartbeats while work continues.
 */
export async function consumeAssistantStream(
  opts: ConsumeOpts,
): Promise<ConsumeAssistantStreamResult> {
  let text = '';
  let streamError: unknown;
  const iterator = opts.textStream[Symbol.asyncIterator]();

  try {
    while (!opts.step.signal.aborted) {
      let next: IteratorResult<string>;
      try {
        next = await Promise.race([iterator.next(), whenAborted(opts.step.signal)]);
      } catch (e) {
        if (isAbortError(e)) break;
        throw e;
      }
      if (next.done) break;
      text += next.value;
      opts.onText?.(text);
      if (opts.shouldStop?.(text)) {
        opts.step.stop();
        break;
      }
    }
    try {
      // If the user stopped the run, do not wait on delayed response metadata.
      await Promise.race([opts.response, whenAborted(opts.step.signal)]);
    } catch (e) {
      // Abort during flush: keep partial text. Propagate real errors.
      if (!isAbortError(e)) streamError = e;
    }
  } catch (e) {
    if (!isAbortError(e)) {
      streamError = e;
    }
  } finally {
    // Do not await return(): a hung upstream iterator may never resume.
    try {
      void iterator.return?.();
    } catch {
      /* ignore */
    }
  }

  if (streamError) throw streamError;

  return {
    text,
    userAborted: opts.parentSignal.aborted,
  };
}
