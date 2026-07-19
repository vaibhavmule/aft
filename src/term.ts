/**
 * aft — terminal UI (beautiful CLI via @clack/prompts)
 *
 * Thin wrapper so commands share one look: intro / steps / notes / outro.
 */
import * as p from "@clack/prompts";
import pc from "picocolors";

export function aftIntro(title: string, detail?: string) {
  const badge = pc.bgWhite(pc.black(pc.bold(" aft ")));
  p.intro(detail ? `${badge}  ${title}  ${pc.dim("·")}  ${detail}` : `${badge}  ${title}`);
}

export function aftOutro(message: string) {
  p.outro(message);
}

export function aftCancel(message: string) {
  p.cancel(message);
}

export const aftLog = {
  info: (msg: string) => p.log.info(msg),
  success: (msg: string) => p.log.success(msg),
  warn: (msg: string) => p.log.warn(msg),
  error: (msg: string) => p.log.error(msg),
  step: (msg: string) => p.log.step(msg),
  message: (msg: string) => p.log.message(msg),
};

export function aftNote(message: string, title?: string) {
  p.note(message, title);
}

/** Clack spinner with succeed / fail helpers (ora-like). */
export function aftSpinner() {
  const s = p.spinner();
  return {
    start(message: string) {
      s.start(message);
    },
    message(message: string) {
      s.message(message);
    },
    succeed(message: string) {
      s.stop(message);
    },
    fail(message: string) {
      s.stop(pc.red(message));
    },
    warn(message: string) {
      s.stop(pc.yellow(message));
    },
  };
}

export type AftSpinner = ReturnType<typeof aftSpinner>;

/**
 * Drop-in for `ora(msg).start()` — starts immediately.
 * Use `.text =` / `.succeed()` / `.fail()` like ora.
 */
export function spin(message: string) {
  const s = aftSpinner();
  s.start(message);
  return {
    set text(value: string) {
      s.message(String(value).slice(0, 100));
    },
    succeed(msg: string) {
      s.succeed(msg);
    },
    fail(msg: string) {
      s.fail(msg);
    },
    warn(msg: string) {
      s.warn(msg);
    },
  };
}