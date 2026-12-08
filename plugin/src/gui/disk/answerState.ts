// The window answers a preflight's Skip, Confirm and Cancel itself and runs the preflight again for
// Try again; the server part answers the rest.
import { type Accessor, createSignal } from "solid-js";
import type { JobView } from "../../rpc.ts";
import type { Rpc } from "../appsState.ts";
import { messageOf } from "../words.ts";
import { actionOf, followedOf } from "./askModel.ts";
import type { Ask, AskOption } from "../../rpc.ts";
import type { AsksRpc, Gate, RunAsks } from "./askState.ts";
import { type Flow, type FlowEvent, runOf } from "./flowModel.ts";
import { OPEN, WORKING } from "./gateModel.ts";
import type { Control } from "./runBarModel.ts";
import type { ProgressRun } from "./progressModel.ts";

export interface AnswerPorts {
  readonly rpc: Rpc;
  readonly asksRpc: AsksRpc;
  readonly flow: Accessor<Flow>;
  readonly send: (event: FlowEvent) => void;
  // Follows the run's job from now on.
  readonly track: (ref: string, job: JobView) => Promise<void>;
  // Stops following the run's job.
  readonly halt: () => void;
  readonly notice: (text: string | null) => void;
  readonly gate: Gate;
  readonly runAsks: RunAsks;
}

const runFor = async (ports: AnswerPorts, ref: string): Promise<ProgressRun> => {
  const shown = runOf(ports.flow());
  if (shown?.run.ref === ref) return shown.run;
  const read = ports.runAsks.runOf(ref) ?? (await ports.rpc.run({ run: ref }));
  if (read === null) throw new Error(`run ${ref} is gone`);
  return read;
};

// The run acts again: the flow follows it in place.
const goOn = (
  ports: AnswerPorts,
  run: ProgressRun,
  selected: ReadonlyArray<string>,
  job: JobView,
) => {
  const state = ports.flow();
  const shown = runOf(state);
  if (shown?.run.ref !== run.ref) ports.send({ _tag: "Follow", run, selected });
  else if (state._tag === "Summary") ports.send({ _tag: "Resumed" });
  return ports.track(run.ref, job);
};

// Runs the work for an ask, with where its answer is on the ask.
const working = async (ports: AnswerPorts, ask: Ask, work: () => Promise<void>) => {
  ports.runAsks.mark(ask.id, WORKING);
  try {
    await work();
    ports.runAsks.mark(ask.id, OPEN);
  } catch (error) {
    ports.runAsks.mark(ask.id, { _tag: "Failed", message: messageOf(error) });
  }
};

const resume = async (ports: AnswerPorts, ref: string, answered: () => void) => {
  const job = await ports.asksRpc.resumeRun({ run: ref });
  answered();
  const run = await runFor(ports, ref);
  await goOn(ports, run, followedOf(run), job);
};

const answerRun = async (ports: AnswerPorts, ref: string, ask: Ask, option: AskOption) => {
  const job = await ports.asksRpc.answerAsk({ run: ref, ask: ask.id, option: option.id });
  const run = await runFor(ports, ref);
  await goOn(ports, run, followedOf(run), job);
};

const answer = (ports: AnswerPorts, ask: Ask, option: AskOption): Promise<void> => {
  const action = actionOf(ask, option);
  if (action._tag === "Local") return ports.gate.answerLocal(ask, option);
  if (action._tag === "Recheck") return ports.gate.recheck(action.ask);
  const ref = action.run;
  if (ref === null) return ports.gate.answerServer(ask, option);
  return working(ports, ask, () => answerRun(ports, ref, ask, option));
};

// Pause, Resume and Stop of the run shown: the bar says it at once ("Stopping…") and the
// server part's answer settles it; what goes wrong is the bar's notice, and the bar is back.
const controls = (ports: AnswerPorts) => {
  const [acting, setActing] = createSignal<Control | null>(null);
  const shownRef = () => runOf(ports.flow())?.run.ref ?? null;
  const answered = () => setActing(null);
  const guarded = async (control: Control, work: (ref: string) => Promise<void>) => {
    const ref = shownRef();
    if (ref === null || acting() !== null) return;
    ports.notice(null);
    setActing(control);
    try {
      await work(ref);
    } catch (error) {
      ports.notice(messageOf(error));
    } finally {
      answered();
    }
  };
  return {
    acting,
    pause: () =>
      guarded("Pause", async (ref) => {
        await ports.asksRpc.pauseRun({ run: ref });
        const run = await ports.rpc.run({ run: ref });
        if (run !== null) ports.send({ _tag: "RunUpdated", run });
      }),
    resume: () => guarded("Resume", (ref) => resume(ports, ref, answered)),
    stop: () =>
      guarded("Stop", async (ref) => {
        const run = await ports.rpc.abort({ run: ref });
        ports.halt();
        ports.send({ _tag: "Finished", run });
      }),
  };
};

export const createAnswers = (ports: AnswerPorts) => ({
  answer: (ask: Ask, option: AskOption) => answer(ports, ask, option),
  ...controls(ports),
});
