type ErrorHandler = (error: unknown, fatal?: boolean) => void;

interface ErrorUtils {
  getGlobalHandler(): ErrorHandler;
  setGlobalHandler(handler: ErrorHandler): void;
}

export function installErrorHandler(utils: ErrorUtils, record: ErrorHandler) {
  const previous = utils.getGlobalHandler();
  let inHandler = false;
  let forwarding = false;
  const forward: ErrorHandler = (error, fatal) => {
    if (forwarding) return;
    forwarding = true;
    try {
      previous(error, fatal);
    } finally {
      forwarding = false;
    }
  };
  utils.setGlobalHandler((error, fatal) => {
    if (inHandler) {
      forward(error, fatal);
      return;
    }
    inHandler = true;
    try {
      record(error, fatal);
    } catch {
      // The original handler still receives the original error.
    } finally {
      try {
        forward(error, fatal);
      } finally {
        inHandler = false;
      }
    }
  });
}

export function createCrashRecorder<T>(
  write: (report: T, fatal: boolean) => void,
  now: () => number,
  enabled: () => boolean,
) {
  let recent: number[] = [];
  let writing = false;
  return (makeReport: () => T, fatal: boolean) => {
    if (writing || !enabled()) return;
    if (!fatal) {
      const at = now();
      recent = recent.filter((time) => at - time < 60_000);
      if (recent.length >= 5) return;
      recent.push(at);
    }
    writing = true;
    try {
      write(makeReport(), fatal);
    } catch {
      // Error capture is best effort, including serialization of thrown values.
    } finally {
      writing = false;
    }
  };
}
