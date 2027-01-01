import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Eye,
  FlaskConical,
  Lightbulb,
  RotateCcw,
  Sparkles,
  Target,
} from 'lucide-react';
import type { Difficulty, ParameterValues, SimulationResult } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import { cn } from '../lib/format';
import { MathText } from './MathText';
import { detectMisconceptions } from '../lib/misconceptions';
import { buildAdaptiveChallenge, checkChallenge } from '../lib/challenges';
import { paramsEqual } from '../lib/validation';
import type { NotebookRecord } from '../lib/notebook';
import {
  loadLearnerProfile,
  recordChallengeCompleted,
  recordChallengeStarted,
  recordEvaluation,
  recordPrediction,
  saveLearnerProfile,
  type LearnerProfile,
} from '../lib/learner';

interface StageDef {
  id: string;
  label: string;
  icon: typeof Lightbulb;
  hint: string;
}

const STAGES: StageDef[] = [
  { id: 'predict', label: 'Predict', icon: Lightbulb, hint: 'Commit to a guess' },
  { id: 'experiment', label: 'Experiment', icon: FlaskConical, hint: 'Change one thing at a time' },
  { id: 'observe', label: 'Observe', icon: Eye, hint: 'Read the real measurements' },
  { id: 'explain', label: 'Explain', icon: BookOpen, hint: 'Compare and connect to theory' },
  { id: 'reflect', label: 'Reflect', icon: Sparkles, hint: 'Transfer the idea' },
];

type CycleChallenge = NonNullable<NotebookRecord['challenge']>;
export interface CyclePatch {
  progress?: Partial<NotebookRecord['progress']>;
  status?: NotebookRecord['status'];
  evaluation?: NotebookRecord['evaluation'];
  challenge?: CycleChallenge;
}

export interface LearningCycleProps {
  notebook?: (Pick<NotebookRecord, 'status' | 'progress' | 'evaluation'> & { challenge?: CycleChallenge }) | null;
  onNotebookUpdate?: (patch: CyclePatch, lockBaseline?: boolean) => boolean;
  onNewNotebook?: () => boolean;
  meta: RegisteredSimulation;
  result: SimulationResult;
  learningObjectives: string[];
  predictionQuestion: string;
  challenge?: string;
  /** Current validated parameters; enables the prediction check and adaptive challenge. */
  params?: ParameterValues;
  difficulty?: Difficulty;
  /** Called when the learner locks a prediction and begins the experiment, and on Run again. */
  onRun: () => void;
}

export function LearningCycle({ meta, result, learningObjectives, predictionQuestion, challenge, params, difficulty, onRun, notebook, onNotebookUpdate, onNewNotebook }: LearningCycleProps) {
  const [stage, setStage] = useState(notebook?.progress.stage ?? 0);
  const [unlocked, setUnlocked] = useState(notebook?.progress.unlocked ?? 0);
  const [prediction, setPrediction] = useState(notebook?.progress.hypothesis ?? '');
  const [observation, setObservation] = useState(notebook?.progress.observations ?? '');
  const [reflection, setReflection] = useState(notebook?.progress.conclusion ?? '');
  const [completed, setCompleted] = useState(notebook?.status === 'completed');
  const [showHint, setShowHint] = useState(false);
  const [baselineParams, setBaselineParams] = useState<ParameterValues | null>(notebook?.progress.baselineParams ?? null);
  const [profile, setProfile] = useState<LearnerProfile>(() => loadLearnerProfile());
  const recordedRef = useRef<string>('');
  const [assigned, setAssigned] = useState<CycleChallenge | undefined>(notebook?.challenge);
  const [savedEvaluation, setSavedEvaluation] = useState(notebook?.evaluation);

  const activeParams = params ?? meta.defaultParams;
  const activeDifficulty = difficulty ?? meta.difficulty;
  const actualSummary = useMemo(
    () => result.measurements.slice(0, 4).map((m) => `${m.label}: ${m.value}${m.unit ? ' ' + m.unit : ''}`).join(' · '),
    [result],
  );
  const reflectChallenge = challenge ?? meta.learning.challenge;

  // Deterministic evaluation of the locked prediction against the engine.
  const evaluation = useMemo(() => {
    if (!prediction.trim() || !baselineParams) return null;
    return detectMisconceptions(meta, {
      prediction,
      baselineParams,
      currentParams: activeParams,
      currentResult: result,
    });
  }, [baselineParams, prediction, activeParams, meta, result]);

  const challengeCheck = useMemo(() => {
    if (stage !== 4 || !params || !assigned?.definition?.checks.length) return null;
    // Keep the selected checks fixed when controls or learner history change.
    return checkChallenge({
      ...assigned.definition, id: assigned.id, simulationId: meta.id, title: assigned.title, difficulty: activeDifficulty,
      prompt: assigned.instructions, successCriteria: assigned.criteria.join(' '), targetSummary: '',
      currentSnapshot: [], understanding: { level: 'novice', accuracy: null, attempts: 0, activeMisconceptions: 0 },
    }, meta, activeParams);
  }, [stage, assigned, meta, params, activeParams, activeDifficulty]);

  const rememberEvaluation = () => {
    if (!evaluation) return;
    const key = `${evaluation.signature}:${JSON.stringify(activeParams)}`;
    if (recordedRef.current === key) return;
    recordedRef.current = key;
    setProfile((prev) => {
      const next = recordEvaluation(prev, meta.id, evaluation);
      saveLearnerProfile(next);
      return next;
    });
  };

  useEffect(() => {
    if (completed || assigned?.completed || !assigned || !challengeCheck?.met) return;
    const outcome = `Criteria met. ${challengeCheck.details.map((detail) => `${detail.check}: ${detail.current}`).join('; ')}`;
    const checked = { ...assigned, outcome, completed: true };
    if (onNotebookUpdate?.({ challenge: checked }) === false) return;
    setAssigned(checked);
    setProfile((prev) => {
      const next = recordChallengeCompleted(prev, checked.id, meta.id);
      saveLearnerProfile(next);
      return next;
    });
  }, [assigned, challengeCheck, completed, meta.id, onNotebookUpdate]);

  const goTo = (next: number) => {
    if (next > unlocked) return;
    if (onNotebookUpdate?.({ progress: { stage: next } }) === false) return;
    setStage(next);
  };
  const changedSettings = !baselineParams || !paramsEqual(baselineParams, activeParams);
  const advance = (next: number) => {
    if (next === 2 && unlocked < 2 && !changedSettings) return;
    const nextEvaluation = !completed && next === 3 && evaluation ? {
      verdict: evaluation.verdict,
      summary: `${evaluation.feedback} ${evaluation.evidence}`,
      misconceptions: evaluation.hits.map((hit) => `${hit.myth} — ${hit.correction}`),
    } : undefined;
    let nextChallenge: CycleChallenge | undefined;
    if (!completed && next === 4 && params && !assigned) {
      const choice = buildAdaptiveChallenge({ meta, params: activeParams, result, difficulty: activeDifficulty, profile });
      nextChallenge = {
        id: choice.id, title: choice.title, instructions: choice.prompt, criteria: [choice.successCriteria], completed: false,
        definition: { tier: choice.tier, steps: choice.steps, hint: choice.hint, reason: choice.reason, checks: choice.checks },
      };
    }
    if (onNotebookUpdate?.({ progress: { stage: next, unlocked: Math.max(unlocked, next) }, evaluation: nextEvaluation, challenge: nextChallenge }) === false) return;
    if (nextEvaluation && JSON.stringify(savedEvaluation) !== JSON.stringify(nextEvaluation)) {
      rememberEvaluation();
      setSavedEvaluation(nextEvaluation);
    }
    if (nextChallenge) {
      setAssigned(nextChallenge);
      const id = nextChallenge.id;
      setProfile((prev) => {
        if (prev.challenges.some((item) => item.id === id)) return prev;
        const updated = recordChallengeStarted(prev, id, meta.id);
        saveLearnerProfile(updated);
        return updated;
      });
    }
    setUnlocked((u) => Math.max(u, next));
    setStage(next);
  };
  const lockPredictionAndRun = () => {
    if (completed || baselineParams || prediction.trim().length < 3) return;
    const snapshot = { ...activeParams };
    if (onNotebookUpdate?.({ progress: { stage: 1, unlocked: 1, hypothesis: prediction, baselineParams: snapshot } }, true) === false) return;
    setBaselineParams(snapshot);
    recordedRef.current = '';
    setProfile((prev) => {
      const next = recordPrediction(prev, meta.id, prediction, snapshot);
      saveLearnerProfile(next);
      return next;
    });
    onRun();
    setUnlocked(1);
    setStage(1);
  };
  const startOver = () => {
    setStage(0);
    setUnlocked(0);
    setPrediction('');
    setObservation('');
    setReflection('');
    setCompleted(false);
    setShowHint(false);
    setBaselineParams(null);
    setAssigned(undefined);
    setSavedEvaluation(undefined);
    recordedRef.current = '';
  };
  const finishCycle = () => {
    if (completed || reflection.trim().length < 3 || onNotebookUpdate?.({ status: 'completed', progress: { stage: 4, conclusion: reflection } }) === false) return;
    setCompleted(true);
  };
  const repeatExperiment = () => {
    if (onNewNotebook?.() === false) return;
    startOver();
    onRun();
  };

  return (
    <section className="panel overflow-hidden" aria-labelledby="learning-cycle-title">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[color:rgb(var(--ui-line)/0.54)] px-5 py-4 sm:px-6">
        <div>
          <p className="eyebrow">Learning cycle</p>
          <h2 id="learning-cycle-title" className="mt-1 font-display text-lg font-semibold text-[color:rgb(var(--ui-ink))]">
            Predict → Experiment → Observe → Explain → Reflect
          </h2>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">
            A five-stage routine that turns every simulation into an inquiry. You will commit to a prediction before testing it, then compare it with the engine’s actual computed measurements.
          </p>
        </div>
        {completed ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[color:rgb(var(--ui-success)/0.3)] bg-[color:rgb(var(--ui-success)/0.1)] px-3 py-1 text-xs font-semibold text-[color:rgb(var(--ui-success))]">
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            Cycle complete
          </span>
        ) : (
          <span className="rounded-full border border-[color:rgb(var(--ui-line)/0.9)] bg-[color:rgb(var(--ui-ink)/0.03)] px-3 py-1 font-mono text-xs text-[color:rgb(var(--ui-muted))]">
            Stage {stage + 1} of 5
          </span>
        )}
      </div>

      <div className="border-b border-[color:rgb(var(--ui-line)/0.54)] px-3 py-3 sm:px-6">
        <ol className="flex min-w-max items-center gap-1 overflow-x-auto pb-1 sm:min-w-0" aria-label="Learning cycle stages">
          {STAGES.map((s, index) => {
            const Icon = s.icon;
            const isCurrent = index === stage;
            const isDone = index < stage || (index === 4 && completed);
            const canVisit = index <= unlocked;
            return (
              <li key={s.id} className="flex flex-1 items-center gap-1">
                <button
                  type="button"
                  onClick={() => goTo(index)}
                  disabled={!canVisit}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={cn(
                    'flex min-w-[112px] flex-1 items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors',
                    isCurrent
                      ? 'border-[color:rgb(var(--ui-accent)/0.45)] bg-[color:rgb(var(--ui-accent)/0.09)]'
                      : canVisit
                        ? 'border-[color:rgb(var(--ui-line)/0.63)] bg-[color:rgb(var(--ui-ink)/0.02)] hover:border-[color:rgb(var(--ui-line))]'
                        : 'cursor-not-allowed border-transparent bg-transparent opacity-50',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border text-xs font-semibold',
                      isDone
                        ? 'border-[color:rgb(var(--ui-success)/0.35)] bg-[color:rgb(var(--ui-success)/0.15)] text-[color:rgb(var(--ui-success))]'
                        : isCurrent
                          ? 'border-[color:rgb(var(--ui-accent)/0.4)] bg-[color:rgb(var(--ui-accent)/0.15)] text-[color:rgb(var(--ui-accent))]'
                          : 'border-[color:rgb(var(--ui-line)/0.9)] bg-[color:rgb(var(--ui-ink)/0.03)] text-[color:rgb(var(--ui-muted))]',
                    )}
                  >
                    {isDone ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
                  </span>
                  <span className="min-w-0">
                    <span className={cn('block text-[13px] font-semibold leading-tight', isCurrent ? 'text-[color:rgb(var(--ui-ink))]' : 'text-[color:rgb(var(--ui-copy))]')}>{s.label}</span>
                    <span className="mt-0.5 hidden text-xs leading-tight text-[color:rgb(var(--ui-muted)/0.88)] lg:block">{s.hint}</span>
                  </span>
                </button>
                {index < STAGES.length - 1 ? <span className={cn('h-px w-3 shrink-0', index < unlocked ? 'bg-[color:rgb(var(--ui-accent)/0.4)]' : 'bg-[color:rgb(var(--ui-ink)/0.1)]')} aria-hidden="true" /> : null}
              </li>
            );
          })}
        </ol>
      </div>

      <div className="px-5 py-5 sm:px-6">
        {stage === 0 ? (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
            <div>
              <h3 className="font-display text-base font-semibold text-[color:rgb(var(--ui-ink))]">Before you touch a slider: what do you think will happen?</h3>
              <p className="mt-2 rounded-xl border border-[color:rgb(var(--ui-accent)/0.2)] bg-[color:rgb(var(--ui-accent)/0.07)] px-3.5 py-3 text-sm leading-relaxed text-[color:rgb(var(--ui-copy))]">{predictionQuestion}</p>
              <label htmlFor="lc-prediction" className="mt-4 mb-1.5 block text-xs font-medium text-[color:rgb(var(--ui-copy))]">
                Your prediction — a sentence with a direction and, if you can, a reason
              </label>
              <textarea
                id="lc-prediction"
                className="field min-h-[92px] resize-y text-[13px] leading-relaxed"
                placeholder="I predict that… because…"
                maxLength={1200}
                value={prediction}
                readOnly={completed || Boolean(baselineParams)}
                onChange={(e) => {
                  const hypothesis = e.target.value;
                  setPrediction(hypothesis);
                  onNotebookUpdate?.({ progress: { hypothesis } });
                }}
              />
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button type="button" className="btn-primary" onClick={completed ? repeatExperiment : baselineParams ? () => goTo(1) : lockPredictionAndRun} disabled={!completed && prediction.trim().length < 3}>
                  {completed ? 'Run again with a new prediction' : baselineParams ? 'Return to experiment' : 'Lock prediction & run experiment'}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
                <span className="text-xs text-[color:rgb(var(--ui-muted))]">Your prediction stays visible in the Explain stage for comparison.</span>
              </div>
            </div>
            <aside className="glass-soft p-4">
              <p className="text-xs font-semibold text-[color:rgb(var(--ui-muted)/0.88)]">What you are trying to learn</p>
              <ul className="mt-2.5 space-y-2">
                {learningObjectives.slice(0, 4).map((objective) => (
                  <li key={objective} className="flex gap-2 text-xs leading-relaxed text-[color:rgb(var(--ui-copy))]">
                    <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[color:rgb(var(--ui-accent))]" aria-hidden="true" />
                    <span>{objective}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 border-t border-[color:rgb(var(--ui-line)/0.54)] pt-3 text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">
                The simulation does not grade your prediction. Its job is to give you trustworthy measurements to compare against it.
              </p>
            </aside>
          </div>
        ) : null}

        {stage === 1 ? (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
            <div>
              <h3 className="font-display text-base font-semibold text-[color:rgb(var(--ui-ink))]">Run the experiment and change one variable at a time.</h3>
              <p className="mt-2 text-sm leading-relaxed text-[color:rgb(var(--ui-copy))]">
                Your prediction is locked in. Use the controls to test it: change one parameter, let the animation run, and watch which measurements respond. If the simulation is paused, press Play or Restart in the stage toolbar above.
              </p>
              <ol className="mt-4 space-y-2.5 text-sm leading-relaxed text-[color:rgb(var(--ui-copy))]">
                <li className="flex gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[color:rgb(var(--ui-accent)/0.3)] bg-[color:rgb(var(--ui-accent)/0.1)] font-mono text-xs text-[color:rgb(var(--ui-accent))]">1</span>
                  <span>Find the parameter that your prediction is about. Note its starting value.</span>
                </li>
                <li className="flex gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[color:rgb(var(--ui-accent)/0.3)] bg-[color:rgb(var(--ui-accent)/0.1)] font-mono text-xs text-[color:rgb(var(--ui-accent))]">2</span>
                  <span>Change only that parameter — or load one of the presets — and let the run complete.</span>
                </li>
                <li className="flex gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[color:rgb(var(--ui-accent)/0.3)] bg-[color:rgb(var(--ui-accent)/0.1)] font-mono text-xs text-[color:rgb(var(--ui-accent))]">3</span>
                  <span>Read the live measurements and graphs, not just the moving picture.</span>
                </li>
              </ol>
              <div className="mt-5 flex flex-wrap gap-2">
                <button type="button" className="btn-secondary" onClick={() => goTo(0)}>
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  Revisit prediction
                </button>
                <button type="button" className="btn-primary" onClick={() => advance(2)} disabled={unlocked < 2 && !changedSettings}>
                  Collect observations
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              {unlocked < 2 && !changedSettings ? <p className="mt-2 text-xs text-[color:rgb(var(--ui-muted))]">Change at least one control from the locked baseline to collect observations.</p> : null}
            </div>
            <aside className="glass-soft p-4">
              <p className="text-xs font-semibold text-[color:rgb(var(--ui-accent))]">Your locked prediction</p>
              <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-[color:rgb(var(--ui-copy))]">{prediction}</p>
              <p className="mt-4 border-t border-[color:rgb(var(--ui-line)/0.54)] pt-3 text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">
                Tip: a good test changes one thing. If you change two parameters together, you will not know which one caused the difference.
              </p>
            </aside>
          </div>
        ) : null}

        {stage === 2 ? (
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-semibold text-[color:rgb(var(--ui-ink))]">Observe: these are the engine’s actual computed measurements.</h3>
                <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-[color:rgb(var(--ui-copy))]">
                  They update with the controls, so they reflect the current settings. Read every value and unit before writing anything.
                </p>
              </div>
              <span className="rounded-full border border-[color:rgb(var(--ui-line)/0.9)] bg-[color:rgb(var(--ui-ink)/0.03)] px-3 py-1 font-mono text-xs text-[color:rgb(var(--ui-muted))]">Live from the mathematical engine</span>
            </div>
            <dl className="mt-4 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {result.measurements.map((m) => (
                <div key={m.label} className="glass-soft px-3.5 py-3">
                  <dt className="text-xs font-semibold text-[color:rgb(var(--ui-muted)/0.88)]">{m.label}</dt>
                  <dd className="mt-1 font-mono text-lg font-semibold text-[color:rgb(var(--ui-ink))]">
                    {m.value}
                    {m.unit ? <span className="ml-1.5 text-xs font-normal text-[color:rgb(var(--ui-muted))]">{m.unit}</span> : null}
                  </dd>
                  {m.hint ? <p className="mt-1 text-xs leading-snug text-[color:rgb(var(--ui-muted)/0.88)]">{m.hint}</p> : null}
                </div>
              ))}
            </dl>
            <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
              <div>
                <label htmlFor="lc-observation" className="mb-1.5 block text-xs font-medium text-[color:rgb(var(--ui-copy))]">
                  What did you observe? Quote at least one measured value or describe the shape of a graph.
                </label>
                <textarea
                  id="lc-observation"
                  className="field min-h-[86px] resize-y text-[13px] leading-relaxed"
                  placeholder="The measured value of … changed from … to … when I …"
                  maxLength={1200}
                  value={observation}
                  readOnly={completed}
                  onChange={(e) => {
                    const observations = e.target.value;
                    setObservation(observations);
                    onNotebookUpdate?.({ progress: { observations } });
                  }}
                />
              </div>
              <div className="flex flex-col justify-between gap-3">
                <p className="text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">
                  Observation is not yet explanation. First record <em>what</em> happened; the next stage asks <em>why</em> and compares it with your prediction.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-secondary" onClick={() => goTo(1)}>
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    Keep experimenting
                  </button>
                  <button type="button" className="btn-primary" onClick={() => advance(3)} disabled={observation.trim().length < 3}>
                    Explain my result
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {stage === 3 ? (
          <div>
            <h3 className="font-display text-base font-semibold text-[color:rgb(var(--ui-ink))]">Explain: put your prediction beside the measured result.</h3>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="glass-soft p-4">
                <p className="text-xs font-semibold text-[color:rgb(var(--ui-accent))]">What you predicted</p>
                <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-[color:rgb(var(--ui-copy))]">{prediction}</p>
              </div>
              <div className="glass-soft p-4">
                <p className="text-xs font-semibold text-[color:rgb(var(--ui-accent))]">What actually happened</p>
                <p className="mt-2 text-[13px] leading-relaxed text-[color:rgb(var(--ui-copy))]">{actualSummary}</p>
                <p className="mt-2 text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">Observation noted: {observation}</p>
              </div>
            </div>
            {completed && savedEvaluation ? (
              <div className="glass-soft mt-4 p-4">
                <p className="text-xs font-semibold">Saved prediction check: {savedEvaluation.verdict}</p>
                <p className="mt-2 text-sm">{savedEvaluation.summary}</p>
                {savedEvaluation.misconceptions.map((item) => <p key={item} className="mt-1 text-xs">{item}</p>)}
              </div>
            ) : evaluation ? (
              <div className="mt-4 rounded-xl border border-[color:rgb(var(--ui-line)/0.63)] bg-[color:rgb(var(--ui-ink)/0.022)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[color:rgb(var(--ui-muted)/0.88)]">Prediction check · from engine output</p>
                  <span
                    className={cn(
                      'rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                      evaluation.verdict === 'consistent'
                        ? 'border-[color:rgb(var(--ui-success)/0.3)] bg-[color:rgb(var(--ui-success)/0.1)] text-[color:rgb(var(--ui-success))]'
                        : evaluation.verdict === 'contradicted'
                          ? 'border-[color:rgb(var(--ui-warn)/0.3)] bg-[color:rgb(var(--ui-warn)/0.1)] text-[color:rgb(var(--ui-warn))]'
                          : 'border-[color:rgb(var(--ui-line)/0.9)] bg-[color:rgb(var(--ui-ink)/0.03)] text-[color:rgb(var(--ui-muted))]',
                    )}
                  >
                    {evaluation.verdict === 'consistent' ? 'Matches the engine' : evaluation.verdict === 'contradicted' ? 'Differs from the engine' : 'Not comparable yet'}
                  </span>
                </div>
                <p className="mt-2 text-[13px] leading-relaxed text-[color:rgb(var(--ui-copy))]">{evaluation.feedback}</p>
                <p className="mt-1.5 text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">{evaluation.evidence}</p>
                {evaluation.hits.map((hit) => (
                  <div key={hit.id} className="mt-3 rounded-lg border border-[color:rgb(var(--ui-warn)/0.25)] bg-[color:rgb(var(--ui-warn)/0.06)] px-3 py-2.5">
                    <p className="text-xs font-semibold text-[color:rgb(var(--ui-warn))]">Possible misconception: “{hit.myth}”</p>
                    <p className="mt-1 text-xs leading-relaxed text-[color:rgb(var(--ui-copy))]">{hit.correction}</p>
                  </div>
                ))}
                <p className="mt-2 text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">Next step: {evaluation.nextStep}</p>
              </div>
            ) : null}
            <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
              <div>
                <p className="text-xs font-semibold text-[color:rgb(var(--ui-muted)/0.88)]">The scientific explanation</p>
                <p className="mt-2 text-sm leading-relaxed text-[color:rgb(var(--ui-copy))]">{meta.learning.overview}</p>
                <div className="mt-3 rounded-xl border border-[color:rgb(var(--ui-accent)/0.2)] bg-[color:rgb(var(--ui-accent)/0.05)] px-3.5 py-3 text-[13px] leading-relaxed text-[color:rgb(var(--ui-copy))]">
                  <span className="font-semibold text-[color:rgb(var(--ui-accent))]">This run: </span>
                  {result.summary}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="btn-secondary" onClick={() => goTo(2)}>
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    Back to observations
                  </button>
                  <button type="button" className="btn-primary" onClick={() => advance(4)}>
                    Continue to reflect
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <aside className="glass-soft p-4">
                <p className="text-xs font-semibold text-[color:rgb(var(--ui-muted)/0.88)]">Equations behind the result</p>
                <div className="mt-2 space-y-3">
                  {meta.learning.formulas.slice(0, 2).map((formula) => (
                    <div key={formula.label}>
                      <p className="text-xs font-semibold text-[color:rgb(var(--ui-copy))]">{formula.label}</p>
                      <div className="mt-1 overflow-x-auto rounded-lg border border-[color:rgb(var(--ui-line)/0.54)] bg-black/20 px-3 py-2 text-[color:rgb(var(--ui-accent))]">
                        <MathText latex={formula.latex} display />
                      </div>
                      {formula.note ? <p className="mt-1 text-xs leading-snug text-[color:rgb(var(--ui-muted)/0.88)]">{formula.note}</p> : null}
                    </div>
                  ))}
                </div>
              </aside>
            </div>
          </div>
        ) : null}

        {stage === 4 ? (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <div>
              <h3 className="font-display text-base font-semibold text-[color:rgb(var(--ui-ink))]">Reflect: transfer the idea to a new question.</h3>
              <div className="mt-3 rounded-xl border border-[color:rgb(var(--ui-accent)/0.25)] bg-[color:rgb(var(--ui-accent)/0.07)] px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-[color:rgb(var(--ui-accent))]">
                    <Target className="h-3.5 w-3.5" aria-hidden="true" />
                    {assigned?.definition ? `Adaptive challenge · ${assigned.definition.tier}` : 'Follow-up challenge'}
                  </p>
                  {assigned?.completed || challengeCheck ? (
                    <span
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-xs font-semibold',
                        assigned?.completed || challengeCheck?.met
                          ? 'border-[color:rgb(var(--ui-success)/0.3)] bg-[color:rgb(var(--ui-success)/0.1)] text-[color:rgb(var(--ui-success))]'
                          : 'border-[color:rgb(var(--ui-line)/0.9)] bg-[color:rgb(var(--ui-ink)/0.03)] text-[color:rgb(var(--ui-muted))]',
                      )}
                    >
                      {assigned?.completed || challengeCheck?.met ? 'Criteria met' : 'Criteria not met yet'}
                    </span>
                  ) : null}
                </div>
                {assigned ? (
                  <>
                    <p className="mt-1.5 text-sm font-semibold leading-snug text-[color:rgb(var(--ui-ink))]">{assigned.title}</p>
                    <p className="mt-1 text-sm leading-relaxed text-[color:rgb(var(--ui-copy))]">{assigned.instructions}</p>
                    <ol className="mt-2.5 space-y-1.5">
                      {assigned.definition?.steps.map((step, index) => (
                        <li key={step} className="flex gap-2 text-xs leading-relaxed text-[color:rgb(var(--ui-copy))]">
                          <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[color:rgb(var(--ui-accent)/0.3)] bg-[color:rgb(var(--ui-accent)/0.1)] font-mono text-[10px] text-[color:rgb(var(--ui-accent))]">{index + 1}</span>
                          <span>{step}</span>
                        </li>
                      ))}
                    </ol>
                    <p className="mt-2.5 text-xs leading-relaxed text-[color:rgb(var(--ui-copy))]">
                      <span className="font-semibold">Success criteria: </span>
                      {assigned.criteria.join(' ')}
                    </p>
                    {assigned.definition ? <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => setShowHint((value) => !value)}>
                        {showHint ? 'Hide hint' : 'Show hint'}
                      </button>
                      <span className="text-xs leading-snug text-[color:rgb(var(--ui-muted))]">{assigned.definition.reason}</span>
                    </div> : null}
                    {showHint && assigned.definition ? (
                      <p className="mt-2 rounded-lg border border-[color:rgb(var(--ui-line)/0.54)] bg-[color:rgb(var(--ui-ink)/0.02)] px-3 py-2 text-xs leading-relaxed text-[color:rgb(var(--ui-copy))]">{assigned.definition.hint}</p>
                    ) : null}
                    {assigned.outcome ? <p className="mt-2 text-xs text-[color:rgb(var(--ui-success))]">{assigned.outcome}</p> : null}
                    {!assigned.completed && challengeCheck ? (
                      <ul className="mt-2.5 space-y-1">
                        {challengeCheck.details.map((detail, index) => (
                          <li key={`${detail.check}-${index}`} className="flex gap-2 text-xs leading-snug text-[color:rgb(var(--ui-muted))]">
                            <span className={detail.met ? 'text-[color:rgb(var(--ui-success))]' : ''}>{detail.met ? '✓' : '○'}</span>
                            <span>
                              {detail.check} — current: <span className="font-mono text-[color:rgb(var(--ui-copy))]">{detail.current}</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </>
                ) : (
                  <p className="mt-1.5 text-sm leading-relaxed text-[color:rgb(var(--ui-copy))]">{reflectChallenge}</p>
                )}
              </div>
              <label htmlFor="lc-reflection" className="mt-4 mb-1.5 block text-xs font-medium text-[color:rgb(var(--ui-copy))]">
                Your reflection — what surprised you, what you would test next, and why
              </label>
              <textarea
                id="lc-reflection"
                className="field min-h-[92px] resize-y text-[13px] leading-relaxed"
                placeholder="One thing I would now predict differently is… because…"
                maxLength={1200}
                value={reflection}
                readOnly={completed}
                onChange={(e) => {
                  const conclusion = e.target.value;
                  setReflection(conclusion);
                  onNotebookUpdate?.({ progress: { conclusion } });
                }}
              />
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={completed || reflection.trim().length < 3}
                  onClick={finishCycle}
                >
                  <Check className="h-4 w-4" aria-hidden="true" />
                  Save reflection &amp; finish
                </button>
                <button type="button" className="btn-secondary" onClick={repeatExperiment}>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  Run again with a new prediction
                </button>
                {completed ? (
                  <span className="inline-flex items-center gap-1.5 self-center text-xs font-medium text-[color:rgb(var(--ui-success))]">
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Reflection recorded
                  </span>
                ) : null}
              </div>
              {completed ? (
                <p className="mt-3 text-[13px] leading-relaxed text-[color:rgb(var(--ui-muted))]">
                  Your reflection is kept in this browser's notebook. SimuVerse AI does not send it to a server.
                </p>
              ) : null}
            </div>
            <aside className="glass-soft p-4">
              <p className="text-xs font-semibold text-[color:rgb(var(--ui-warn))]">A common trap to avoid</p>
              <p className="mt-2 text-[13px] font-medium leading-snug text-[color:rgb(var(--ui-copy))]">{meta.learning.misconceptions[0].myth}</p>
              <p className="mt-2 text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">{meta.learning.misconceptions[0].truth}</p>
              <p className="mt-4 border-t border-[color:rgb(var(--ui-line)/0.54)] pt-3 text-xs leading-relaxed text-[color:rgb(var(--ui-muted))]">
                If your prediction and the measurement disagreed, that is useful data — not a failure. Identify which assumption or quantity you misjudged, then run again.
              </p>
            </aside>
          </div>
        ) : null}
      </div>
    </section>
  );
}
