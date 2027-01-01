import { describe, expect, it } from 'vitest';
import { getSimulation } from '../src/simulations/registry';
import { detectMisconceptions, prioritisedMisconceptions } from '../src/lib/misconceptions';
import {
  assessUnderstanding,
  emptyLearnerProfile,
  normaliseLearnerProfile,
  profileFromContext,
  recordEvaluation,
  recordPrediction,
  toLearnerContext,
  type LearnerProfile,
} from '../src/lib/learner';

const pendulum = getSimulation('simple_pendulum')!;

function evaluate(prediction: string, change: Record<string, number | string>) {
  const baselineParams = { ...pendulum.defaultParams };
  const currentParams = { ...pendulum.defaultParams, ...change };
  return detectMisconceptions(pendulum, { prediction, baselineParams, currentParams });
}

describe('personalized misconception detection', () => {
  it('detects the mass-period misconception when a prediction contradicts the engine', () => {
    const report = evaluate('A heavier bob swings slower, so the period will increase.', { mass: 3 });
    expect(report.verdict).toBe('contradicted');
    expect(report.targetLabel).toBe('Measured period');
    expect(report.predictedDirection).toBe('increase');
    expect(report.observedDirection).toBe('unchanged');
    expect(report.hits).toHaveLength(1);
    expect(report.hits[0]).toMatchObject({ id: 'simple_pendulum:0', confidence: 'high' });
    expect(report.hits[0].myth).toMatch(/heavier bob/i);
    expect(report.hits[0].correction).toMatch(/mass cancels/i);
    expect(report.evidence).toContain('Bob mass');
    expect(report.feedback).toContain('stayed the same');
    expect(report.signature).toContain('simple_pendulum:contradicted');
  });

  it('confirms a prediction that matches the computed direction and reports no misconception', () => {
    const report = evaluate('If the length increases, the period will increase.', { length: 4 });
    expect(report.verdict).toBe('consistent');
    expect(report.observedDirection).toBe('increase');
    expect(report.hits).toEqual([]);
    expect(report.feedback).toMatch(/matched the engine/i);
    expect(report.evidence).toMatch(/Measured period/);
  });

  it('flags a generic direction mismatch even without a catalogued misconception', () => {
    const report = evaluate('The period will decrease when the length is longer.', { length: 4 });
    expect(report.verdict).toBe('contradicted');
    expect(report.observedDirection).toBe('increase');
    expect(report.hits).toEqual([]);
    expect(report.predictedDirection).toBe('decrease');
  });

  it('handles the "stays the same" claim and infers a missing target only when one quantity changed', () => {
    const wrongUnchanged = evaluate('The period will stay the same.', { gravity: 1.62 });
    expect(wrongUnchanged.verdict).toBe('contradicted');
    expect(wrongUnchanged.predictedDirection).toBe('unchanged');
    expect(wrongUnchanged.observedDirection).toBe('increase');

    const inferred = evaluate('It will increase.', { length: 4 });
    expect(inferred.targetLabel).toBe('Measured period');
    expect(inferred.verdict).toBe('consistent');
    expect(inferred.confidence).toBe('low');
  });

  it('returns an honest inconclusive report when nothing was changed or no claim was parsed', () => {
    const unchanged = detectMisconceptions(pendulum, {
      prediction: 'The period will increase.',
      baselineParams: pendulum.defaultParams,
      currentParams: pendulum.defaultParams,
    });
    expect(unchanged.verdict).toBe('inconclusive');
    expect(unchanged.signature).toContain('no-change');
    expect(unchanged.feedback).toMatch(/No parameter has changed/i);

    const tooShort = evaluate('hmm', { length: 4 });
    expect(tooShort.verdict).toBe('inconclusive');

    const noClaim = evaluate('I am not sure about this one at all.', { length: 4 });
    expect(noClaim.verdict).toBe('inconclusive');
    expect(noClaim.signature).toContain('no-claim');

    const noDirection = evaluate('The period is interesting.', { length: 4 });
    expect(noDirection.verdict).toBe('inconclusive');
    expect(noDirection.targetLabel).toBe('Measured period');
  });

  it('works across other simulations with engine-derived evidence', () => {
    const wave = getSimulation('wave_interference')!;
    const waveReport = detectMisconceptions(wave, {
      prediction: 'The resultant amplitude will decrease.',
      baselineParams: { ...wave.defaultParams },
      currentParams: { ...wave.defaultParams, phaseDiff: 180 },
    });
    expect(waveReport.verdict).toBe('consistent');
    expect(waveReport.targetLabel).toBe('Resultant amplitude');
    expect(waveReport.baselineValue).toBe('4.00 m');
    expect(waveReport.currentValue).toBe('0.00 m');

    const kmeans = getSimulation('kmeans_clustering')!;
    const kmReport = detectMisconceptions(kmeans, {
      prediction: 'The final WCSS will decrease when k is 6.',
      baselineParams: { ...kmeans.defaultParams },
      currentParams: { ...kmeans.defaultParams, clusters: 6 },
    });
    expect(kmReport.verdict).toBe('consistent');
    expect(kmReport.targetLabel).toBe('Final WCSS');

    const ringsMyth = detectMisconceptions(kmeans, {
      prediction: 'K-means can find concentric rings, so the WCSS will stay the same.',
      baselineParams: { ...kmeans.defaultParams, distribution: 'rings', clusters: 2 },
      currentParams: { ...kmeans.defaultParams, distribution: 'rings', clusters: 6 },
    });
    expect(ringsMyth.verdict).toBe('contradicted');
    expect(ringsMyth.hits[0]?.myth).toMatch(/concentric rings/i);

    const gradient = getSimulation('gradient_descent')!;
    const gdReport = detectMisconceptions(gradient, {
      prediction: 'A larger learning rate always reaches the minimum faster, so the final loss stays the same.',
      baselineParams: { ...gradient.defaultParams, learningRate: 0.3 },
      currentParams: { ...gradient.defaultParams, learningRate: 2.1 },
    });
    expect(['contradicted', 'inconclusive']).toContain(gdReport.verdict);
  });
});

describe('learner profile personalization', () => {
  it('records prediction outcomes, raises misconceptions, and resolves them after a correct prediction', () => {
    let profile: LearnerProfile = emptyLearnerProfile();
    profile = recordPrediction(profile, pendulum.id, 'A heavier bob swings slower', pendulum.defaultParams);
    expect(profile.lastPredictions.simple_pendulum.text).toBe('A heavier bob swings slower');

    const wrong = evaluate('A heavier bob swings slower, so the period will increase.', { mass: 3 });
    profile = recordEvaluation(profile, pendulum.id, wrong);
    let summary = assessUnderstanding(profile, pendulum.id);
    expect(summary.level).toBe('novice');
    expect(summary.accuracy).toBe(0);
    expect(summary.attempts).toBe(1);
    expect(summary.activeMisconceptions.map((m) => m.id)).toEqual(['simple_pendulum:0']);
    expect(summary.recommendation).toBe('simplify');

    const right = evaluate('If the length increases, the period will increase.', { length: 4 });
    profile = recordEvaluation(profile, pendulum.id, right);
    summary = assessUnderstanding(profile, pendulum.id);
    expect(summary.attempts).toBe(2);
    expect(summary.accuracy).toBe(0.5);
    expect(summary.activeMisconceptions).toEqual([]);
    expect(summary.recommendation).toBe('maintain');

    // A repeated contradiction reactivates the misconception and counts it.
    profile = recordEvaluation(profile, pendulum.id, wrong);
    profile = recordEvaluation(profile, pendulum.id, wrong);
    const mismatch = profile.misconceptions.find((m) => m.id === 'simple_pendulum:0');
    expect(mismatch?.count).toBe(3);
    expect(mismatch?.resolved).toBe(false);
  });

  it('reaches proficient when predictions consistently match, including across context round-trips', () => {
    let profile: LearnerProfile = emptyLearnerProfile();
    const right = evaluate('If the length increases, the period will increase.', { length: 4 });
    for (let i = 0; i < 3; i++) profile = recordEvaluation(profile, pendulum.id, right);
    const summary = assessUnderstanding(profile, pendulum.id);
    expect(summary.level).toBe('proficient');
    expect(summary.accuracy).toBe(1);
    expect(summary.recommendation).toBe('stretch');

    // Compact context → reconstructed profile keeps the same assessment.
    const context = toLearnerContext(profile, pendulum.id);
    expect(context.accuracy).toBe(1);
    expect(context.attempts).toBe(3);
    const rebuilt = profileFromContext(pendulum, context);
    const rebuiltSummary = assessUnderstanding(rebuilt, pendulum.id);
    expect(rebuiltSummary.attempts).toBe(3);
    expect(rebuiltSummary.accuracy).toBe(1);
    expect(rebuiltSummary.level).toBe('proficient');

    // Reconstructed misconceptions keep their catalogue ids so challenges can target them.
    const withMyth = profileFromContext(pendulum, {
      level: 'novice',
      accuracy: 0,
      attempts: 1,
      activeMisconceptions: [pendulum.learning.misconceptions[0].myth],
      recommendation: 'simplify',
    });
    expect(assessUnderstanding(withMyth, pendulum.id).activeMisconceptions[0].id).toBe('simple_pendulum:0');
    expect(assessUnderstanding(withMyth, pendulum.id).level).toBe('novice');
  });

  it('validates untrusted stored profiles and prioritises active misconceptions', () => {
    const cleaned = normaliseLearnerProfile({
      version: 99,
      records: [{ simulationId: 'simple_pendulum', verdict: 'consistent', signature: 'sig', at: 'now' }, { bogus: true }, 'nope'],
      misconceptions: [
        { id: 'simple_pendulum:0', simulationId: 'simple_pendulum', myth: 'm', correction: 'c', count: 1000, resolved: 'no' },
        { nonsense: true },
      ],
      lastPredictions: { simple_pendulum: { text: 'prediction', baselineParams: { length: 2, bad: [] }, at: 'now' } },
      challenges: [{ id: 'x', simulationId: 'simple_pendulum' }],
    });
    expect(cleaned.records).toHaveLength(1);
    expect(cleaned.misconceptions).toHaveLength(1);
    expect(cleaned.misconceptions[0].count).toBe(99);
    expect(cleaned.misconceptions[0].resolved).toBe(false);
    expect(cleaned.lastPredictions.simple_pendulum.baselineParams).toEqual({ length: 2 });
    expect(cleaned.challenges).toHaveLength(1);
    expect(normaliseLearnerProfile(null)).toEqual(emptyLearnerProfile());
    expect(normaliseLearnerProfile({ records: 'nope' }).records).toEqual([]);

    const ordered = prioritisedMisconceptions(pendulum, ['simple_pendulum:1']);
    expect(ordered[0].myth).toBe(pendulum.learning.misconceptions[1].myth);
    expect(ordered[0].active).toBe(true);
    expect(ordered[1].active).toBe(false);
  });
});
