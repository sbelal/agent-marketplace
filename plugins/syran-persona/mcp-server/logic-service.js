/**
 * logic-service.js
 *
 * Pure deterministic calculation and runtime inspection routines for Syran.
 * Adheres strictly to Command-Query Separation (CQS), Single Responsibility Principle (SRP),
 * and zero-default public boundary validation.
 * All functions are pure, side-effect free, and deterministic.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pluginRoot = path.dirname(__dirname);

const HOOK_CHAR_LIMIT = 10000;
const PROBABILITY_PROVENANCE_VALUES = new Set(['measured', 'estimated', 'mixed']);
const TRADEOFF_PROVENANCE_VALUES = new Set(['measured', 'estimated']);
const TRADEOFF_DIRECTIONS = new Set(['maximize', 'minimize']);
const PRIOR_SUM_TOLERANCE = 1e-4;

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function inspectPluginManifest() {
  const manifestPath = path.join(pluginRoot, 'plugin.json');
  const exists = fs.existsSync(manifestPath);
  if (!exists) {
    return {
      path: 'plugin.json',
      exists: false,
      valid_json: false,
      version: null
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const validJson = isPlainObject(parsed);
    const version = (validJson && typeof parsed.version === 'string' && parsed.version.trim())
      ? parsed.version.trim()
      : null;
    return {
      path: 'plugin.json',
      exists: true,
      valid_json: validJson,
      version
    };
  } catch {
    return {
      path: 'plugin.json',
      exists: true,
      valid_json: false,
      version: null
    };
  }
}

function inspectDirectivesFile() {
  const agentsPath = path.join(pluginRoot, 'rules', 'AGENTS.md');
  const exists = fs.existsSync(agentsPath);
  if (!exists) {
    return {
      path: 'rules/AGENTS.md',
      exists: false,
      readable: false,
      char_count: null,
      hook_char_limit: HOOK_CHAR_LIMIT,
      within_hook_budget: false
    };
  }
  try {
    const content = fs.readFileSync(agentsPath, 'utf8');
    const charCount = content.length;
    return {
      path: 'rules/AGENTS.md',
      exists: true,
      readable: true,
      char_count: charCount,
      hook_char_limit: HOOK_CHAR_LIMIT,
      within_hook_budget: charCount < HOOK_CHAR_LIMIT
    };
  } catch {
    return {
      path: 'rules/AGENTS.md',
      exists: true,
      readable: false,
      char_count: null,
      hook_char_limit: HOOK_CHAR_LIMIT,
      within_hook_budget: false
    };
  }
}

/**
 * Pure query: Returns strictly live MCP liveness and deterministic filesystem/budget checks.
 * Emits zero hardcoded persona strings or fabricated directive booleans.
 *
 * @param {string[]} [activeTools=[]] Tool names registered by the MCP server
 * @returns {Object} Live liveness and deterministic runtime checks
 */
export function getServerStatus(activeTools = []) {
  const manifest = inspectPluginManifest();
  const directives = inspectDirectivesFile();
  const toolsList = Array.isArray(activeTools)
    ? activeTools.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim())
    : [];

  return {
    ok: Boolean(manifest.valid_json && manifest.version !== null && directives.within_hook_budget),
    server: 'syran-logic',
    version: manifest.version,
    node_version: process.version,
    active_tools: toolsList,
    checks: {
      manifest_file: {
        path: manifest.path,
        exists: manifest.exists,
        valid_json: manifest.valid_json
      },
      directives_file: directives
    }
  };
}

/**
 * Pure calculation: Strict zero-default Bayesian posterior probability and expected-value engine.
 * Requires explicit label, weight, risk, prior (summing to 1.0), positive total likelihood,
 * and explicit provenance on every hypothesis (or via top-level defaultProvenance).
 *
 * @param {Array<{ label: string, weight: number, risk: number, prior: number, provenance?: 'measured'|'estimated'|'mixed' }>} hypotheses
 * @param {'measured'|'estimated'|'mixed'} [defaultProvenance]
 * @returns {Object} Probabilistic evaluation or aggregated validation error
 */
export function evaluateProbability(hypotheses, defaultProvenance = undefined) {
  const errors = [];

  if (!Array.isArray(hypotheses) || hypotheses.length === 0) {
    return {
      status: 'error',
      officer: 'Syran',
      message: 'Validation failed for syran_evaluate_probability: 1 input error(s) detected.',
      errors: ['At least one hypothesis object is required in "hypotheses".']
    };
  }

  let normalizedDefaultProvenance = undefined;
  if (defaultProvenance !== undefined) {
    if (typeof defaultProvenance !== 'string' || !PROBABILITY_PROVENANCE_VALUES.has(defaultProvenance)) {
      errors.push('Top-level "provenance" must be one of "measured", "estimated", or "mixed".');
    } else {
      normalizedDefaultProvenance = defaultProvenance;
    }
  }

  const seenLabels = new Set();
  const validated = [];

  for (let idx = 0; idx < hypotheses.length; idx++) {
    const h = hypotheses[idx];
    if (!isPlainObject(h)) {
      errors.push(`Hypothesis at index ${idx} must be a non-null plain object.`);
      continue;
    }

    const hasValidLabel = typeof h.label === 'string' && h.label.trim().length > 0;
    const label = hasValidLabel ? h.label.trim() : `index ${idx}`;
    if (!hasValidLabel) {
      errors.push(`Hypothesis at index ${idx} must specify a non-empty string "label".`);
    } else {
      const labelKey = label.toLowerCase();
      if (seenLabels.has(labelKey)) {
        errors.push(`Duplicate hypothesis label "${label}" is not permitted.`);
      } else {
        seenLabels.add(labelKey);
      }
    }

    const validWeight = typeof h.weight === 'number' && Number.isFinite(h.weight) && h.weight >= 0;
    if (!validWeight) {
      errors.push(`Hypothesis "${label}" must specify an explicit finite numeric "weight" >= 0.`);
    }

    const validRisk = typeof h.risk === 'number' && Number.isFinite(h.risk) && h.risk >= 0 && h.risk <= 1;
    if (!validRisk) {
      errors.push(`Hypothesis "${label}" must specify an explicit finite numeric "risk" between 0 and 1.`);
    }

    const validPrior = typeof h.prior === 'number' && Number.isFinite(h.prior) && h.prior >= 0 && h.prior <= 1;
    if (!validPrior) {
      errors.push(`Hypothesis "${label}" must specify an explicit finite numeric "prior" between 0 and 1.`);
    }

    let resolvedProvenance = null;
    if (h.provenance !== undefined) {
      if (typeof h.provenance !== 'string' || !PROBABILITY_PROVENANCE_VALUES.has(h.provenance)) {
        errors.push(`Hypothesis "${label}" specifies invalid "provenance": expected "measured", "estimated", or "mixed".`);
      } else {
        resolvedProvenance = h.provenance;
      }
    } else if (normalizedDefaultProvenance !== undefined) {
      resolvedProvenance = normalizedDefaultProvenance;
    } else if (defaultProvenance === undefined) {
      errors.push(`Hypothesis "${label}" must specify an explicit "provenance" ("measured", "estimated", or "mixed") or supply top-level "provenance".`);
    }

    if (hasValidLabel && validWeight && validRisk && validPrior && resolvedProvenance !== null) {
      validated.push({
        label,
        weight: h.weight,
        risk: h.risk,
        prior: h.prior,
        provenance: resolvedProvenance
      });
    }
  }

  let priorSum = 0;
  let totalLikelihood = 0;

  if (errors.length === 0) {
    for (const h of validated) {
      priorSum += h.prior;
      totalLikelihood += h.weight * h.prior;
    }
    if (Math.abs(priorSum - 1.0) > PRIOR_SUM_TOLERANCE) {
      errors.push(`Hypothesis priors must sum to 1.0 within tolerance ${PRIOR_SUM_TOLERANCE} (received ${Number(priorSum.toFixed(6))}).`);
    }
    if (totalLikelihood <= 0) {
      errors.push('Total likelihood across hypotheses must be strictly greater than 0 (at least one hypothesis requires weight * prior > 0).');
    }
  }

  if (errors.length > 0) {
    return {
      status: 'error',
      officer: 'Syran',
      message: `Validation failed for syran_evaluate_probability: ${errors.length} input error(s) detected.`,
      errors
    };
  }

  const provenanceCounts = { measured: 0, estimated: 0, mixed: 0 };
  const evaluations = validated.map((h) => {
    provenanceCounts[h.provenance]++;
    const likelihood = h.weight * h.prior;
    const posteriorProb = likelihood / totalLikelihood;
    const expectedValue = posteriorProb * (1.0 - h.risk);

    return {
      label: h.label,
      prior: Number(h.prior.toFixed(4)),
      weight: Number(h.weight.toFixed(4)),
      probability: Number((posteriorProb * 100).toFixed(2)) + '%',
      posterior_probability: Number(posteriorProb.toFixed(4)),
      risk_factor: Number((h.risk * 100).toFixed(1)) + '%',
      expected_value_rating: Number((expectedValue * 100).toFixed(2)),
      provenance: h.provenance,
      _rawExpectedValue: expectedValue,
      _rawPosterior: posteriorProb
    };
  });

  evaluations.sort((a, b) =>
    (b._rawExpectedValue - a._rawExpectedValue) ||
    (b._rawPosterior - a._rawPosterior) ||
    a.label.localeCompare(b.label)
  );

  const cleanEvaluations = evaluations.map(({ _rawExpectedValue, _rawPosterior, ...rest }) => rest);

  let overallProvenance = 'mixed';
  if (provenanceCounts.measured === validated.length) {
    overallProvenance = 'measured';
  } else if (provenanceCounts.estimated === validated.length) {
    overallProvenance = 'estimated';
  }

  const containsEstimates = overallProvenance !== 'measured';
  const epistemicWarning = containsEstimates
    ? 'Computed probabilities rely upon estimated or mixed inputs; empirical measurement is required before treating percentages as verified fact.'
    : null;

  const optimalLabel = cleanEvaluations[0].label;
  let advisory = `Logically, hypothesis '${optimalLabel}' presents the optimal expected value rating.`;
  if (containsEstimates) {
    advisory += ' Note that non-measured inputs were supplied; percentages reflect modeled estimates rather than verified measurements.';
  }

  return {
    status: 'COMPLETE',
    officer: 'Syran',
    prior_sum: Number(priorSum.toFixed(6)),
    evaluated_hypotheses_count: cleanEvaluations.length,
    optimal_hypothesis: optimalLabel,
    provenance_summary: {
      overall: overallProvenance,
      counts: provenanceCounts,
      contains_estimates: containsEstimates,
      epistemic_warning: epistemicWarning
    },
    evaluations: cleanEvaluations,
    advisory
  };
}

/**
 * First-Principles Architectural Trade-Off Matrix for Syran.
 *
 * Performs strict zero-default deterministic multi-attribute utility theory (MAUT)
 * evaluation, Pareto dominance analysis, provenance accounting, and exact closed-form
 * break-even weight sensitivity calculation across competing technical designs.
 *
 * @param {Array<{ name: string, description?: string, scores: Record<string, number>, scoreProvenance?: Record<string, 'measured'|'estimated'> }>} options
 * @param {Array<{ name: string, weight: number, direction: 'maximize'|'minimize', provenance?: 'measured'|'estimated', description?: string }>} criteria
 * @returns {Object} Formal First-Principles Trade-Off Evaluation or aggregated validation error
 */
export function evaluateArchitecturalTradeoffs(options, criteria) {
  const errors = [];

  if (!Array.isArray(options) || options.length < 2) {
    errors.push('A minimum of two candidate architectural options is required in "options".');
  }
  if (!Array.isArray(criteria) || criteria.length === 0) {
    errors.push('Explicit non-empty "criteria" array is required; automatic direction and weight inference is not permitted.');
  }

  const validatedCriteria = [];
  const seenCriteria = new Set();

  if (Array.isArray(criteria) && criteria.length > 0) {
    for (let idx = 0; idx < criteria.length; idx++) {
      const c = criteria[idx];
      if (!isPlainObject(c)) {
        errors.push(`Criterion at index ${idx} must be a non-null plain object.`);
        continue;
      }

      const hasValidName = typeof c.name === 'string' && c.name.trim().length > 0;
      const name = hasValidName ? c.name.trim() : `index ${idx}`;
      if (!hasValidName) {
        errors.push(`Criterion at index ${idx} must specify a non-empty string "name".`);
      } else {
        const key = name.toLowerCase();
        if (seenCriteria.has(key)) {
          errors.push(`Duplicate criterion name "${name}" is not permitted.`);
        } else {
          seenCriteria.add(key);
        }
      }

      const validWeight = typeof c.weight === 'number' && Number.isFinite(c.weight) && c.weight >= 0;
      if (!validWeight) {
        errors.push(`Criterion "${name}" must specify an explicit finite numeric "weight" >= 0.`);
      }

      const validDirection = typeof c.direction === 'string' && TRADEOFF_DIRECTIONS.has(c.direction);
      if (!validDirection) {
        errors.push(`Criterion "${name}" must specify an explicit "direction" ("maximize" or "minimize").`);
      }

      let criterionProvenance = undefined;
      if (c.provenance !== undefined) {
        if (typeof c.provenance !== 'string' || !TRADEOFF_PROVENANCE_VALUES.has(c.provenance)) {
          errors.push(`Criterion "${name}" specifies invalid "provenance": expected "measured" or "estimated".`);
        } else {
          criterionProvenance = c.provenance;
        }
      }

      if (hasValidName && validWeight && validDirection && (c.provenance === undefined || criterionProvenance !== undefined)) {
        validatedCriteria.push({
          name,
          rawWeight: c.weight,
          direction: c.direction,
          provenance: criterionProvenance,
          description: (typeof c.description === 'string' && c.description.trim()) ? c.description.trim() : name
        });
      }
    }
  }

  const rawWeightSum = validatedCriteria.reduce((sum, c) => sum + c.rawWeight, 0);
  if (validatedCriteria.length > 0 && rawWeightSum <= 0) {
    errors.push('Total sum of criterion weights must be strictly greater than 0; silent uniform fallback is not permitted.');
  }

  const validatedOptions = [];
  const seenOptions = new Set();

  if (Array.isArray(options) && options.length >= 2) {
    for (let idx = 0; idx < options.length; idx++) {
      const opt = options[idx];
      if (!isPlainObject(opt)) {
        errors.push(`Candidate option at index ${idx} must be a non-null plain object.`);
        continue;
      }

      const hasValidName = typeof opt.name === 'string' && opt.name.trim().length > 0;
      const name = hasValidName ? opt.name.trim() : `index ${idx}`;
      if (!hasValidName) {
        errors.push(`Candidate option at index ${idx} must specify a non-empty string "name".`);
      } else {
        const key = name.toLowerCase();
        if (seenOptions.has(key)) {
          errors.push(`Duplicate candidate option name "${name}" is not permitted.`);
        } else {
          seenOptions.add(key);
        }
      }

      const hasValidScores = isPlainObject(opt.scores);
      if (!hasValidScores) {
        errors.push(`Candidate option "${name}" must specify a "scores" object with finite numeric values for all criteria.`);
      }

      let validScoreProvObj = true;
      if (opt.scoreProvenance !== undefined) {
        if (!isPlainObject(opt.scoreProvenance)) {
          validScoreProvObj = false;
          errors.push(`Candidate option "${name}" specifies invalid "scoreProvenance": expected a plain object mapping criterion names to "measured" or "estimated".`);
        } else {
          for (const [pKey, pVal] of Object.entries(opt.scoreProvenance)) {
            if (typeof pVal !== 'string' || !TRADEOFF_PROVENANCE_VALUES.has(pVal)) {
              validScoreProvObj = false;
              errors.push(`Candidate option "${name}" specifies invalid provenance for "${pKey}": expected "measured" or "estimated".`);
            }
          }
        }
      }

      const resolvedCellProvenance = {};
      let allCellsValid = hasValidScores && validScoreProvObj;

      if (hasValidScores && validatedCriteria.length > 0) {
        for (const c of validatedCriteria) {
          const rawVal = opt.scores[c.name];
          if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
            allCellsValid = false;
            errors.push(`Candidate option "${name}" is missing a finite numeric score for criterion "${c.name}".`);
          }

          const cellProv = (validScoreProvObj && opt.scoreProvenance && opt.scoreProvenance[c.name] !== undefined)
            ? opt.scoreProvenance[c.name]
            : c.provenance;
          if (cellProv === undefined) {
            allCellsValid = false;
            errors.push(`Candidate option "${name}" is missing explicit provenance ("measured" or "estimated") for criterion "${c.name}".`);
          } else {
            resolvedCellProvenance[c.name] = cellProv;
          }
        }
      }

      if (hasValidName && allCellsValid) {
        validatedOptions.push({
          name,
          description: (typeof opt.description === 'string') ? opt.description.trim() : '',
          scores: opt.scores,
          cellProvenance: resolvedCellProvenance
        });
      }
    }
  }

  if (errors.length > 0) {
    return {
      status: 'error',
      officer: 'Syran',
      message: `Validation failed for syran_evaluate_tradeoffs: ${errors.length} input error(s) detected.`,
      errors
    };
  }

  const normalizedCriteria = validatedCriteria.map((c) => ({
    name: c.name,
    weight: c.rawWeight / rawWeightSum,
    rawWeight: c.rawWeight,
    direction: c.direction,
    description: c.description
  }));

  const criteriaBounds = {};
  for (const c of normalizedCriteria) {
    const values = validatedOptions.map((o) => o.scores[c.name]);
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    criteriaBounds[c.name] = { min: minVal, max: maxVal, range: maxVal - minVal };
  }

  let measuredCells = 0;
  let estimatedCells = 0;

  const evaluatedOptions = validatedOptions.map((opt) => {
    const rawNormalizedScores = {};
    const normalizedScores = {};
    let rawUtility = 0;

    for (const c of normalizedCriteria) {
      const rawVal = opt.scores[c.name];
      const { min, max, range } = criteriaBounds[c.name];
      let norm = 1.0;
      if (range > 0) {
        norm = c.direction === 'maximize'
          ? (rawVal - min) / range
          : (max - rawVal) / range;
      }
      rawNormalizedScores[c.name] = norm;
      normalizedScores[c.name] = Number(norm.toFixed(4));
      rawUtility += norm * c.weight;

      if (opt.cellProvenance[c.name] === 'measured') {
        measuredCells++;
      } else {
        estimatedCells++;
      }
    }

    return {
      name: opt.name,
      description: opt.description,
      rawScores: opt.scores,
      scoreProvenance: opt.cellProvenance,
      normalizedScores,
      _rawNormalizedScores: rawNormalizedScores,
      _rawUtility: rawUtility,
      utility: Number(rawUtility.toFixed(4)),
      utilityPercentage: Number((rawUtility * 100).toFixed(2)) + '%',
      isDominated: false,
      dominatedBy: []
    };
  });

  // Pareto Dominance Analysis (using exact unrounded normalized scores)
  for (let i = 0; i < evaluatedOptions.length; i++) {
    for (let j = 0; j < evaluatedOptions.length; j++) {
      if (i === j) continue;
      const optA = evaluatedOptions[i];
      const optB = evaluatedOptions[j];

      let aAtLeastAsGood = true;
      let aStrictlyBetter = false;

      for (const c of normalizedCriteria) {
        const scoreA = optA._rawNormalizedScores[c.name];
        const scoreB = optB._rawNormalizedScores[c.name];
        if (scoreA < scoreB - 1e-12) {
          aAtLeastAsGood = false;
          break;
        }
        if (scoreA > scoreB + 1e-12) {
          aStrictlyBetter = true;
        }
      }

      if (aAtLeastAsGood && aStrictlyBetter) {
        optB.isDominated = true;
        optB.dominatedBy.push(optA.name);
      }
    }
  }

  evaluatedOptions.sort((a, b) => (b._rawUtility - a._rawUtility) || a.name.localeCompare(b.name));

  const paretoFrontier = evaluatedOptions
    .filter((o) => !o.isDominated)
    .map((o) => o.name);

  const optimalOption = evaluatedOptions[0];
  const competingOptions = evaluatedOptions.slice(1);

  const computeBreakEven = (challenger, criterion) => {
    const dK = challenger._rawNormalizedScores[criterion.name] - optimalOption._rawNormalizedScores[criterion.name];
    if (dK <= 1e-12) return null;

    const deltaU = Math.max(0, optimalOption._rawUtility - challenger._rawUtility);
    const wK = criterion.weight;
    const tStar = (deltaU + wK * dK) / (deltaU + dK);
    const weightDeltaRequired = Math.max(0, tStar - wK);
    const otherRawWeight = rawWeightSum - criterion.rawWeight;
    const breakEvenRawWeight = (otherRawWeight > 0 && tStar < 1.0)
      ? (otherRawWeight * tStar) / (1.0 - tStar)
      : null;
    const rawWeightMultiplier = (breakEvenRawWeight !== null && criterion.rawWeight > 0)
      ? breakEvenRawWeight / criterion.rawWeight
      : null;

    return {
      criterion: criterion.name,
      challengerCandidate: challenger.name,
      currentWeight: Number(wK.toFixed(4)),
      breakEvenWeight: Number(tStar.toFixed(4)),
      breakEvenWeightPercentage: Number((tStar * 100).toFixed(2)) + '%',
      weightDeltaRequired: Number(weightDeltaRequired.toFixed(4)),
      breakEvenRawWeight: breakEvenRawWeight !== null ? Number(breakEvenRawWeight.toFixed(4)) : null,
      rawWeightMultiplier: rawWeightMultiplier !== null ? Number(rawWeightMultiplier.toFixed(2)) : null,
      normalizedAdvantageDelta: Number(dK.toFixed(4)),
      currentlyDisabled: criterion.rawWeight === 0,
      _rawWeightDelta: weightDeltaRequired
    };
  };

  // Full break-even sensitivity analysis across all (challenger, criterion) pairs where challenger outperforms optimal
  const sensitivityEntries = [];
  for (const challenger of competingOptions) {
    for (const c of normalizedCriteria) {
      const be = computeBreakEven(challenger, c);
      if (be) {
        sensitivityEntries.push(be);
      }
    }
  }
  sensitivityEntries.sort((a, b) =>
    (a._rawWeightDelta - b._rawWeightDelta) ||
    a.challengerCandidate.localeCompare(b.challengerCandidate) ||
    a.criterion.localeCompare(b.criterion)
  );
  const sensitivityAnalysis = sensitivityEntries.map(({ _rawWeightDelta, ...rest }) => rest);

  // Critical Pivot Analysis (highest weighted challenger advantage across active criteria + exact break-even)
  let pivotAnalysis = null;
  if (competingOptions.length > 0) {
    let maxAdvantageCriterion = null;
    let maxWeightedDelta = 0;
    let maxRawDelta = 0;
    let bestChallenger = null;

    for (const challenger of competingOptions) {
      for (const c of normalizedCriteria) {
        const rawDelta = challenger._rawNormalizedScores[c.name] - optimalOption._rawNormalizedScores[c.name];
        const weightedDelta = rawDelta * c.weight;
        if (rawDelta > 1e-12 && weightedDelta > maxWeightedDelta) {
          maxWeightedDelta = weightedDelta;
          maxRawDelta = rawDelta;
          maxAdvantageCriterion = c;
          bestChallenger = challenger;
        }
      }
    }

    if (maxAdvantageCriterion && maxWeightedDelta > 0 && bestChallenger) {
      const be = computeBreakEven(bestChallenger, maxAdvantageCriterion);
      pivotAnalysis = {
        criticalDimension: maxAdvantageCriterion.name,
        challengerCandidate: bestChallenger.name,
        runnerUpAdvantageDelta: Number(maxWeightedDelta.toFixed(4)),
        normalizedAdvantageDelta: Number(maxRawDelta.toFixed(4)),
        criterionWeight: Number(maxAdvantageCriterion.weight.toFixed(4)),
        breakEvenWeight: be.breakEvenWeight,
        breakEvenWeightPercentage: be.breakEvenWeightPercentage,
        weightDeltaRequired: be.weightDeltaRequired,
        breakEvenRawWeight: be.breakEvenRawWeight,
        rawWeightMultiplier: be.rawWeightMultiplier,
        explanation: `Candidate '${bestChallenger.name}' demonstrates superior performance in '${maxAdvantageCriterion.name}'. Increasing the normalized weight of '${maxAdvantageCriterion.name}' from ${Number((maxAdvantageCriterion.weight * 100).toFixed(2))}% to ${be.breakEvenWeightPercentage} causes '${bestChallenger.name}' to overtake '${optimalOption.name}'.`
      };
    } else {
      pivotAnalysis = {
        criticalDimension: 'None',
        explanation: `Candidate '${optimalOption.name}' strictly dominates or maintains parity across all weighted dimensions.`
      };
    }
  }

  const totalCells = measuredCells + estimatedCells;
  const measuredRatio = totalCells > 0 ? Number((measuredCells / totalCells).toFixed(4)) : 0;
  let overallProvenance = 'mixed';
  if (measuredCells === totalCells && totalCells > 0) {
    overallProvenance = 'measured';
  } else if (measuredCells === 0) {
    overallProvenance = 'estimated';
  }
  const epistemicWarning = estimatedCells > 0
    ? `${estimatedCells} of ${totalCells} metric cell(s) rely upon estimated values; empirical benchmarking is required before treating composite utilities as verified measurements.`
    : null;

  const provenanceSummary = {
    overall: overallProvenance,
    measuredCells,
    estimatedCells,
    totalCells,
    measuredRatio,
    epistemicWarning
  };

  // Formal Syran Logic Officer counsel (STRICTLY NO CONTRACTIONS)
  let officerCounsel = `Captain, I have evaluated the ${validatedOptions.length} architectural candidates across ${normalizedCriteria.length} dimensions from first principles. `;
  officerCounsel += `The Pareto frontier contains: ${paretoFrontier.join(', ')}. `;
  officerCounsel += `Option '${optimalOption.name}' yields the highest composite utility at ${optimalOption.utilityPercentage}. `;
  if (pivotAnalysis && pivotAnalysis.criticalDimension !== 'None') {
    officerCounsel += `The critical trade-off centers upon '${pivotAnalysis.criticalDimension}'; elevating its normalized weight share to ${pivotAnalysis.breakEvenWeightPercentage} would shift optimality to '${pivotAnalysis.challengerCandidate}'. `;
  }
  if (epistemicWarning) {
    officerCounsel += `Note that ${estimatedCells} of ${totalCells} score cells are estimated rather than measured. `;
  }
  officerCounsel += `It is mathematically optimal to select '${optimalOption.name}' under the designated weight distribution.`;

  const cleanMatrixDetails = evaluatedOptions.map(({ _rawNormalizedScores, _rawUtility, ...rest }) => rest);

  return {
    officer: 'Syran',
    status: 'COMPLETE',
    candidatesEvaluated: validatedOptions.length,
    criteriaCount: normalizedCriteria.length,
    paretoFrontier,
    optimalCandidate: optimalOption.name,
    provenanceSummary,
    utilityRanking: cleanMatrixDetails.map((o, idx) => ({
      rank: idx + 1,
      name: o.name,
      utilityPercentage: o.utilityPercentage,
      utilityScore: o.utility,
      isParetoOptimal: !o.isDominated,
      dominatedBy: o.dominatedBy
    })),
    pivotAnalysis,
    sensitivityAnalysis,
    officerCounsel,
    matrixDetails: cleanMatrixDetails
  };
}
