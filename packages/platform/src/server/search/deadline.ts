export class DeadlineError extends Error {
  override readonly name = 'DeadlineError';
  readonly code = 'deadline' as const;

  constructor(message = 'Search strategy exceeded its deadline') {
    super(message);
  }
}

// Does not cancel in-flight Node work (ONNX inference runs to completion); Postgres queries stop via statement_timeout.
export function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new DeadlineError());
    }, ms);

    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
