import type { NotebookRecord, NotebookSnapshot } from './notebook';
import type { GraphSpec } from '../simulations/types';
import { getSimulation } from '../simulations/registry';

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 44;
const BODY_WIDTH = PAGE_WIDTH - 2 * MARGIN;
const BOTTOM = 56;
const GRAPH_HEIGHT = 132;
const INK = '0.11 0.16 0.23';
const MUTED = '0.31 0.37 0.43';
const ACCENT = '0.06 0.32 0.37';
const RULE = '0.77 0.81 0.84';
const FILL = '0.94 0.97 0.97';

type Alignment = 'left' | 'center' | 'right';

// Base PDF fonts need no network or embedded asset. WinAnsiEncoding carries
// Latin-1 (including ×, ±, °, µ, ², ½), so only characters outside that range
// need a readable spelling. Unknown symbols are dropped rather than printed as '?'.
const substitutions: Record<string, string> = {
  '−': '-', '–': '-', '—': '--', '→': '->', '←': '<-', '↔': '<->', '≤': '<=', '≥': '>=', '≈': '~=', '≠': '!=',
  '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '•': '*', '⋅': '*', '·': '*', '√': 'sqrt', '∞': 'infinity',
  '∝': 'proportional to', '⊕': '(+)', '⊗': '(x)', '∫': 'integral', '∑': 'sum', 'Σ': 'sum', '≪': '<<', '≫': '>>',
  '‖': '||', '∈': 'in', '∂': 'd', '∇': 'grad', '✓': 'yes', '○': 'no', '⌘': 'Cmd', 'ℝ': 'R', 'ℏ': 'hbar',
  'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'Γ': 'Gamma', 'δ': 'delta', 'Δ': 'Delta', 'ε': 'epsilon', 'ζ': 'zeta',
  'η': 'eta', 'θ': 'theta', 'Θ': 'Theta', 'ι': 'iota', 'κ': 'kappa', 'λ': 'lambda', 'Λ': 'Lambda', 'μ': 'mu',
  'ν': 'nu', 'ξ': 'xi', 'π': 'pi', 'Π': 'Pi', 'ρ': 'rho', 'σ': 'sigma', 'τ': 'tau', 'υ': 'upsilon', 'φ': 'phi',
  'Φ': 'Phi', 'χ': 'chi', 'ψ': 'psi', 'Ψ': 'Psi', 'ω': 'omega', 'Ω': 'Omega',
  '′': "'", '″': '"', 'º': ' deg', '₊': '+', '₋': '-', 'ₖ': 'k', 'ₓ': 'x', 'ᵢ': 'i', 'ᵏ': 'k', 'ⁿ': '^n',
  '＝': '=', '＋': '+', '－': '-', '＠': '@',
};

function scriptText(group: string, marker: '_' | '^'): string {
  const normalized = group.replace(/[⁻⁺]/g, (character) => (character === '⁻' ? '-' : '+')).normalize('NFKD').replace(/\u2212/g, '-');
  if (marker === '^') return /^[\w.+-]+$/.test(normalized) ? `^${normalized}` : `^{${normalized}}`;
  return /^[\w.]+$/.test(normalized) ? `_${normalized}` : `_{${normalized}}`;
}

function printable(value: string): string {
  return Array.from(value
    .replace(/[₀-₉]+/g, (group) => scriptText(group, '_'))
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, (group) => scriptText(group, '^')), (character) => {
    if (character === '\n' || character === '\t') return character;
    if (Object.hasOwn(substitutions, character)) return substitutions[character];
    if (/^[\x20-\x7E\xA0-\xFF]$/.test(character)) return character;
    const decomposed = character.normalize('NFKD').replace(/\p{Mark}/gu, '');
    if (/^[\x20-\x7E\xA0-\xFF]*$/.test(decomposed)) return decomposed;
    return '';
  }).join('');
}

function pdfString(value: string): string {
  return printable(value).replace(/[\\()\x00-\x1F\xA0-\xFF]/g, (character) =>
    /[\\()]/.test(character) ? `\\${character}` : `\\${character.charCodeAt(0).toString(8).padStart(3, '0')}`);
}

function widthOf(text: string, size: number, bold = false): number {
  // A small conservative width estimate for wrapping standard Helvetica text.
  return Array.from(text).reduce((width, character) => width + (
    /[ilI.,!'|:; ]/.test(character) ? 0.31 : /[MW@%&]/.test(character) ? 0.96 : /[A-Z]/.test(character) ? 0.74 : 0.62
  ), 0) * size * (bold ? 1.04 : 1);
}

function wrap(text: string, width: number, size: number, bold = false): string[] {
  return printable(text.replace(/\r\n?/g, '\n')).split('\n').flatMap((paragraph) => {
    let line = '';
    const lines: string[] = [];
    for (let word of paragraph.trim().split(/[^\S\r\n]+/).filter(Boolean)) {
      if (line && widthOf(`${line} ${word}`, size, bold) <= width) {
        line += ` ${word}`;
        continue;
      }
      if (line) lines.push(line);
      while (widthOf(word, size, bold) > width) {
        let end = 1;
        while (end < word.length && widthOf(word.slice(0, end + 1), size, bold) <= width) end += 1;
        lines.push(word.slice(0, end));
        word = word.slice(end);
      }
      line = word;
    }
    return [...lines, line];
  });
}

function number(value: number): string {
  // PDF numeric operands do not accept exponent notation.
  return value.toFixed(2);
}

function textCommand(x: number, y: number, value: string, size: number, color = INK, bold = false, align: Alignment = 'left'): string {
  const width = widthOf(printable(value), size, bold);
  const start = x - (align === 'right' ? width : align === 'center' ? width / 2 : 0);
  return `BT /F${bold ? 2 : 1} ${size} Tf ${color} rg 1 0 0 1 ${number(start)} ${number(y)} Tm (${pdfString(value)}) Tj ET`;
}

function visibleDate(value: string): string {
  return Number.isNaN(Date.parse(value)) ? value : new Date(value).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
}

function scope(record: NotebookRecord, side: NotebookSnapshot['side']): string {
  if (side === 'a') return `Side A: ${record.comparison?.aLabel || 'A'}`;
  if (side === 'b') return `Side B: ${record.comparison?.bLabel || 'B'}`;
  return side === 'baseline' ? 'Baseline' : 'Current run';
}

const mathNames: Record<string, string> = {
  alpha: 'alpha', beta: 'beta', gamma: 'gamma', theta: 'theta', pi: 'pi', lambda: 'lambda', mu: 'mu', phi: 'phi', varphi: 'phi',
  omega: 'omega', rho: 'rho', sigma: 'sigma', Delta: 'Delta', delta: 'delta', eta: 'eta', tau: 'tau', chi: 'chi', psi: 'psi',
  zeta: 'zeta', nu: 'nu', kappa: 'kappa', iota: 'iota', xi: 'xi', upsilon: 'upsilon', epsilon: 'epsilon', varepsilon: 'epsilon',
  Gamma: 'Gamma', Theta: 'Theta', Lambda: 'Lambda', Pi: 'Pi', Phi: 'Phi', Psi: 'Psi', Sigma: 'Sigma', Omega: 'Omega',
  cos: 'cos', sin: 'sin', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc', sinh: 'sinh', cosh: 'cosh', tanh: 'tanh',
  log: 'log', ln: 'ln', exp: 'exp', det: 'det', min: 'min', max: 'max', arg: 'arg', lim: 'lim', sum: 'sum', prod: 'product',
  int: 'integral', oint: 'contour integral', gcd: 'gcd',
  le: '<=', leq: '<=', ge: '>=', geq: '>=', ne: '!=', neq: '!=', approx: '~=', sim: '~', simeq: '~=', equiv: '==',
  propto: 'proportional to', in: 'in', notin: 'not in', subset: 'subset', subseteq: 'subset', cup: 'union', cap: 'intersection',
  to: '->', rightarrow: '->', leftarrow: '<-', leftrightarrow: '<->', Longleftrightarrow: '<=>', Leftrightarrow: '<=>', Longrightarrow: '==>',
  cdots: '...', ldots: '...', dots: '...', vdots: '...', ddots: '...', times: 'x', cdot: '*', div: '/', pm: '+-', mp: '-+',
  forall: 'for all', exists: 'exists', infty: 'infinity', partial: 'd', nabla: 'grad',
  lVert: '||', rVert: '||', lvert: '||', rvert: '||', Vert: '||', vert: '|', mid: '|', langle: '<', rangle: '>',
  quad: ' ', qquad: '  ', displaystyle: '', textstyle: '', big: '', Big: '', bigg: '', Bigg: '',
};
const functionNames = new Set(['cos', 'sin', 'tan', 'cot', 'sec', 'csc', 'sinh', 'cosh', 'tanh', 'log', 'ln', 'exp']);

/** Reads a fraction part for linear notation and adds parentheses only when needed. */
function needsFractionParens(part: string): boolean {
  const trimmed = part.trim();
  if (!trimmed) return false;
  if (/^[A-Za-z0-9._^]+$/.test(trimmed)) return false;
  if (trimmed.startsWith('(') && trimmed.endsWith(')') && trimmed.indexOf('(') === 0) {
    let depth = 0;
    let balanced = true;
    for (const character of trimmed) {
      if (character === '(') depth += 1;
      else if (character === ')') depth -= 1;
      if (depth === 0 && character !== trimmed[trimmed.length - 1]) { balanced = false; break; }
    }
    if (balanced && depth === 0) return false;
  }
  return true;
}

/** Linear print notation for the formula vocabulary used by the simulations. */
function readableFormula(latex: string): string {
  let index = 0;
  const skipSpace = () => { while (latex[index] === ' ') index += 1; };
  const readGroup = (): string => {
    skipSpace();
    if (latex[index++] !== '{') throw new Error('Expected formula group');
    return read('}');
  };
  const readDelimiter = (): string => {
    skipSpace();
    const character = latex[index];
    if (character === '\\') {
      const command = /^[A-Za-z]+|^./.exec(latex.slice(index + 1))?.[0];
      if (!command) throw new Error('Incomplete formula command');
      index += 1 + command.length;
      if (command === 'lVert' || command === 'rVert' || command === 'Vert') return '||';
      if (command === 'vert' || command === 'mid') return '|';
      if (command === '{') return '{';
      if (command === '}') return '}';
      if (Object.hasOwn(mathNames, command)) return mathNames[command];
      throw new Error('Unsupported delimiter');
    }
    index += 1;
    return character ?? '';
  };
  const readCommand = (): string => {
    const command = /^[A-Za-z]+|^./.exec(latex.slice(index))?.[0];
    if (!command) throw new Error('Incomplete formula command');
    index += command.length;
    if (['frac', 'dfrac', 'tfrac'].includes(command)) {
      const numerator = readGroup();
      const denominator = readGroup();
      const wrapParts = needsFractionParens(numerator) || needsFractionParens(denominator);
      return wrapParts ? `(${numerator})/(${denominator})` : `${numerator}/${denominator}`;
    }
    if (['sqrt', 'vec', 'hat', 'dot', 'ddot', 'bar', 'overline'].includes(command)) {
      const inner = readGroup();
      const label = command === 'overline' ? 'bar' : command;
      return `${label}(${inner})`;
    }
    if (['mathrm', 'mathbf', 'mathit', 'text', 'operatorname'].includes(command)) return readGroup();
    if (command === 'begin') {
      const environment = readGroup();
      if (environment === 'pmatrix') return `[${read('\\end{pmatrix}')}]`;
      throw new Error('Unsupported environment');
    }
    if (command === '\\') return '; ';
    if (/^[,;:! ]$/.test(command)) return command === '!' ? '' : ' ';
    if (command === 'left' || command === 'right') {
      skipSpace();
      if (latex[index] === '.') { index += 1; return ''; }
      return readDelimiter();
    }
    if (functionNames.has(command)) {
      // Attached fractions/roots are wrapped so sin θ₀/2 is not ambiguous.
      skipSpace();
      const following = /^\\(?:d?frac|tfrac|sqrt)\b/.exec(latex.slice(index));
      if (following) {
        index += 1;
        return ` ${command}(${readCommand()}) `;
      }
      return ` ${command} `;
    }
    if (Object.hasOwn(mathNames, command)) return ` ${mathNames[command]} `;
    throw new Error(`Unsupported formula command: ${command}`);
  };
  const read = (end = ''): string => {
    let value = '';
    const clean = (text: string) => text.replace(/\s+/g, ' ').replace(/\s+([_^,;.)\]])/g, '$1').replace(/([([])\s+/g, '$1').trim();
    while (index < latex.length) {
      if (end && latex.startsWith(end, index)) { index += end.length; return clean(value); }
      const character = latex[index];
      if (character === '^' || character === '_') {
        index += 1;
        skipSpace();
        let token: string;
        if (latex[index] === '{') token = readGroup();
        else if (latex[index] === '\\') { index += 1; token = readCommand(); }
        else token = latex[index++] ?? '';
        value += scriptText(token, character as '_' | '^');
      } else if (character === '{') {
        index += 1;
        value += read('}');
      } else if (character === '\\') {
        index += 1;
        value += readCommand();
      } else {
        index += 1;
        if (character === '&') value += ', ';
        else if (character === '~') value += ' ';
        else value += character;
      }
    }
    if (end) throw new Error('Unclosed formula group');
    return clean(value);
  };
  try {
    return read();
  } catch {
    // Preserve unsupported formulas unchanged rather than risk misleading notation.
    return `LaTeX: ${latex}`;
  }
}

function parameterInfo(record: NotebookRecord, key: string) {
  const meta = getSimulation(record.simulationId);
  const spec = meta?.parameters.find((item) => item.key === key);
  return record.parameterDefinitions?.[key] ?? (spec ? { label: spec.label, unit: spec.unit } : { label: key });
}

function parameterRows(record: NotebookRecord, params: NotebookRecord['params']): string[][] {
  return Object.entries(params).map(([key, value]) => {
    const { label, unit } = parameterInfo(record, key);
    return [label, String(value), unit ?? ''];
  });
}

function metricText(value?: number): string {
  if (value === undefined) return '-';
  if (!Number.isFinite(value)) return '-';
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e7 || abs < 1e-4)) return value.toExponential(5).replace('e+', 'e');
  return String(Number(value.toPrecision(6)));
}

function simulationTitle(record: NotebookRecord): string {
  return getSimulation(record.simulationId)?.title ?? record.simulationId;
}

function parameterPhrase(record: NotebookRecord, params: NotebookRecord['params'], keys?: string[]): string {
  const entries = Object.entries(params).filter(([key]) => !keys || keys.includes(key));
  if (!entries.length) return 'the saved parameter values';
  return entries.map(([key, value]) => {
    const { label, unit } = parameterInfo(record, key);
    return `${label} = ${String(value)}${unit ? ` ${unit}` : ''}`;
  }).join('; ');
}

function latestSnapshot(record: NotebookRecord, side: NotebookSnapshot['side']): NotebookSnapshot | undefined {
  return [...record.snapshots].reverse().find((snapshot) => snapshot.side === side);
}

function measurementLabels(record: NotebookRecord): string[] {
  const comparison = record.comparison;
  if (comparison?.metrics.length) return comparison.metrics.map((metric) => metric.label).slice(0, 4);
  const latest = [...record.snapshots].reverse().find((snapshot) => snapshot.measurements.length);
  return latest ? latest.measurements.map((measurement) => measurement.label).slice(0, 4) : [];
}

export interface ExperimentPlan {
  overview: string;
  objectives: string[];
  predictionQuestion: string;
}

/** Builds plan text from the saved configuration rather than generic simulation metadata. */
export function experimentPlan(record: NotebookRecord): ExperimentPlan {
  const title = simulationTitle(record);
  const measurements = measurementLabels(record);
  const measureText = measurements.length ? measurements.join(', ') : 'the recorded engine measurements';
  const comparison = record.comparison;
  if (comparison) {
    const changed = comparison.independent.map((key) => parameterInfo(record, key).label);
    const fixed = comparison.controlled.map((key) => parameterInfo(record, key).label);
    const changedText = changed.length ? changed.join(', ') : 'no active input';
    const fixedText = fixed.length ? fixed.join(', ') : 'no active inputs';
    const overview = `This comparison records ${title} for two saved sides: A (${comparison.aLabel}) with ${parameterPhrase(record, comparison.a)}, and B (${comparison.bLabel}) with ${parameterPhrase(record, comparison.b)}. Changed input${changed.length === 1 ? '' : 's'}: ${changedText}. Held constant: ${fixedText}.`;
    const objectives = [
      comparison.independent.length === 1
        ? `Measure how changing ${changed[0]} from ${String(comparison.a[comparison.independent[0]] ?? '-')} (${comparison.aLabel}) to ${String(comparison.b[comparison.independent[0]] ?? '-')} (${comparison.bLabel}) affects ${measureText}.`
        : comparison.independent.length > 1
          ? `Compare ${measureText} between ${comparison.aLabel} and ${comparison.bLabel} when several inputs differ (${changedText}), which prevents isolating any single input.`
          : `Check the repeatability of ${measureText} between ${comparison.aLabel} and ${comparison.bLabel}, which use the same active inputs.`,
      `Report the saved engine measurements for each side and identify which inputs were controlled (${fixedText}).`,
      'Use the governing equations and assumptions to explain the recorded differences.',
      `State at least one limitation of the ${title} model when interpreting these results.`,
    ];
    const predictionQuestion = comparison.independent.length === 1
      ? `With ${changed[0]} set to ${String(comparison.a[comparison.independent[0]] ?? '-')} for ${comparison.aLabel} and ${String(comparison.b[comparison.independent[0]] ?? '-')} for ${comparison.bLabel}, and all other active inputs held fixed, how do you predict ${measureText} will change?`
      : `What differences do you predict between ${comparison.aLabel} and ${comparison.bLabel} for ${measureText}, and which inputs would you change to isolate one effect?`;
    return { overview, objectives, predictionQuestion };
  }
  const phrase = parameterPhrase(record, record.params);
  const overview = `This report records ${title} with the saved configuration ${phrase}. Measurements are the saved outputs of the deterministic model for that configuration.`;
  const objectives = [
    measurements.length ? `Record the engine's ${measureText} for ${phrase}.` : `Record the engine measurements for ${phrase}.`,
    'Use the model equations and assumptions to explain why these values occur at this configuration.',
    `State at least one limitation of the ${title} model when applying these results.`,
  ];
  const predictionQuestion = `For ${phrase}, what values do you predict for ${measureText}?`;
  return { overview, objectives, predictionQuestion };
}

function combinedGraphs(record: NotebookRecord): Array<{ graph: GraphSpec; note: string }> {
  if (!record.comparison) return [];
  const a = latestSnapshot(record, 'a');
  const b = latestSnapshot(record, 'b');
  if (!a || !b) return [];
  const combined: Array<{ graph: GraphSpec; note: string }> = [];
  for (const graphA of a.graphs) {
    const graphB = b.graphs.find((entry) => entry.id === graphA.id);
    if (!graphB) continue;
    if (graphA.xLabel !== graphB.xLabel || graphA.yLabel !== graphB.yLabel
      || (graphA.xUnit ?? '') !== (graphB.xUnit ?? '') || (graphA.yUnit ?? '') !== (graphB.yUnit ?? '')) continue;
    if ((graphA.yCap ?? null) !== (graphB.yCap ?? null) || (graphA.referenceX ?? null) !== (graphB.referenceX ?? null)) continue;
    const namesA = graphA.series.map((series) => series.name).sort();
    const namesB = graphB.series.map((series) => series.name).sort();
    if (namesA.length !== namesB.length || namesA.some((name, index) => name !== namesB[index])) continue;
    if (!namesA.length) continue;
    const series: GraphSpec['series'] = [
      ...graphA.series.map((series) => ({ ...series, name: `A (${record.comparison!.aLabel}): ${series.name}` })),
      ...graphB.series.map((series) => ({ ...series, name: `B (${record.comparison!.bLabel}): ${series.name}`, dashed: true })),
    ];
    combined.push({
      graph: { ...graphA, id: `combined-${graphA.id}`, title: `Combined A/B: ${graphA.title}`, series },
      note: `Sides A (${record.comparison.aLabel}) and B (${record.comparison.bLabel}) plotted on one shared scale.`,
    });
  }
  return combined;
}

class Report {
  readonly pages: string[][] = [[]];
  y = PAGE_HEIGHT - 91;

  draw(command: string): void {
    this.pages[this.pages.length - 1].push(command);
  }

  room(height: number): void {
    if (this.y - height < BOTTOM) this.nextPage();
  }

  nextPage(): void {
    this.pages.push([]);
    this.y = PAGE_HEIGHT - 91;
  }

  text(x: number, y: number, value: string, size: number, color = INK, bold = false, align: Alignment = 'left'): void {
    this.draw(textCommand(x, y, value, size, color, bold, align));
  }

  line(x: number, y: number, x2: number, y2: number, color = RULE, weight = 0.65): void {
    this.draw(`${color} RG ${weight} w ${number(x)} ${number(y)} m ${number(x2)} ${number(y2)} l S`);
  }

  rect(x: number, y: number, width: number, height: number, color: string): void {
    this.draw(`${color} rg ${number(x)} ${number(y)} ${number(width)} ${number(height)} re f`);
  }

  paragraph(value: string, size = 10.5, color = INK, bold = false, gap = 7): void {
    const leading = Math.ceil(size * 1.45);
    for (const line of wrap(value, BODY_WIDTH, size, bold)) {
      this.room(leading);
      this.text(MARGIN, this.y - size, line, size, color, bold);
      this.y -= leading;
    }
    this.y -= gap;
  }

  heading(value: string, major = false, keepHeight = 0): void {
    const size = major ? 15 : 11;
    const leading = Math.ceil(size * 1.45);
    const lines = wrap(value, BODY_WIDTH, size, true);
    const needed = (major ? 16 : 0) + lines.length * leading + 5 + keepHeight;
    this.room(needed);
    if (major) {
      this.y -= 6;
      this.line(MARGIN, this.y, PAGE_WIDTH - MARGIN, this.y, ACCENT, 1);
      this.y -= 10;
    }
    for (const line of lines) {
      this.text(MARGIN, this.y - size, line, size, ACCENT, true);
      this.y -= leading;
    }
    this.y -= 5;
  }

  section(label: string, value: string): void {
    this.heading(label, false, 34);
    this.paragraph(value.trim() ? value : 'Not recorded.', 10.5, value.trim() ? INK : MUTED);
  }

  list(label: string, items: string[]): void {
    if (!items.length) return;
    this.heading(label, false, 17);
    for (const item of items) this.paragraph(`- ${item}`, 10.5, INK, false, 1);
    this.y -= 5;
  }

  table(headers: string[], rows: string[][], fractions: number[]): void {
    if (!rows.length) return;
    const widths = fractions.map((fraction) => fraction * BODY_WIDTH);
    const size = 9.5;
    const leading = 14;
    const padding = 5;
    const cells = (row: string[], bold = false) => row.map((cell, i) => wrap(cell, widths[i] - 2 * padding, size, bold));
    const headerCells = cells(headers, true);
    const height = (row: string[][]) => Math.max(...row.map((cell) => cell.length)) * leading + 2 * padding;
    const renderRow = (row: string[][], header: boolean, striped: boolean) => {
      const rowHeight = height(row);
      const bottom = this.y - rowHeight;
      if (header || striped) this.rect(MARGIN, bottom, BODY_WIDTH, rowHeight, FILL);
      this.line(MARGIN, this.y, MARGIN + BODY_WIDTH, this.y);
      this.line(MARGIN, bottom, MARGIN + BODY_WIDTH, bottom);
      let x = MARGIN;
      for (let i = 0; i < widths.length; i += 1) {
        this.line(x, this.y, x, bottom);
        row[i].forEach((line, j) => this.text(x + padding, this.y - size - padding - j * leading, line, size, header ? ACCENT : INK, header));
        x += widths[i];
      }
      this.line(x, this.y, x, bottom);
      this.y = bottom;
    };
    const headerHeight = height(headerCells);
    const pageCapacity = PAGE_HEIGHT - 91 - BOTTOM - headerHeight;
    const startRowPage = () => {
      this.nextPage();
      renderRow(headerCells, true, false);
    };
    const firstRowHeight = height(cells(rows[0]));
    this.room(headerHeight + (firstRowHeight <= pageCapacity ? firstRowHeight : leading + 2 * padding));
    renderRow(headerCells, true, false);
    rows.forEach((row, i) => {
      const lines = cells(row);
      const rowHeight = height(lines);
      if (rowHeight <= pageCapacity && this.y - rowHeight < BOTTOM && i > 0) startRowPage();
      let count = Math.max(...lines.map((cell) => cell.length));
      let offset = 0;
      while (count > 0) {
        if (this.y - leading - 2 * padding < BOTTOM) startRowPage();
        const fit = Math.floor((this.y - BOTTOM - 2 * padding) / leading);
        const chunk = Math.min(count, fit);
        renderRow(lines.map((cell) => cell.slice(offset, offset + chunk)), false, i % 2 === 1);
        count -= chunk;
        offset += chunk;
      }
    });
    this.y -= 12;
  }
}

const SERIES_COLORS = ['0.05 0.34 0.62', '0.62 0.20 0.10', '0.06 0.42 0.30', '0.41 0.23 0.61', '0.49 0.34 0.10', '0.59 0.14 0.35', '0.16 0.37 0.41', '0.34 0.34 0.34'];
const DASHES = ['[]', '[6 3]', '[2 2]', '[7 3 2 3]', '[4 2 1 2]', '[9 3]'];

function tick(value: number): string {
  if (!Number.isFinite(value)) return '-';
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e6 || abs < 1e-4)) return value.toExponential(3).replace('e+', 'e');
  return String(Number(value.toPrecision(4)));
}

function axis(values: number[]) {
  // Scaling first keeps the span finite even for values near Number.MAX_VALUE.
  const scale = Math.max(...values.map(Math.abs)) || 1;
  let low = Math.min(...values) / scale;
  let high = Math.max(...values) / scale;
  if (!Number.isFinite(low) || !Number.isFinite(high)) { low = 0; high = 1; }
  if (low === high) {
    if (high === 1) low -= 0.2;
    else if (low === -1) high += 0.2;
    else { low -= 1; high += 1; }
  }
  const step = ((high - low) * scale) / 4;
  const scientific = Math.max(...values.map(Math.abs)) >= 1e6 || (step > 0 && step < 1e-4);
  let decimals = 0;
  if (!scientific && step > 0 && Number.isFinite(step)) {
    decimals = Math.max(0, Math.min(8, Math.ceil(-Math.log10(step) - 1e-9)));
    const scaled = step * 10 ** decimals;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6 && decimals < 8) decimals += 1;
  }
  const label = (fraction: number) => {
    const value = (low * (1 - fraction) + high * fraction) * scale;
    if (!Number.isFinite(value)) return '-';
    if (scientific) {
      if (value === 0) return '0';
      return value.toExponential(2).replace('e+', 'e');
    }
    const fixed = value.toFixed(decimals);
    return /^-0(?:\.0+)?$/.test(fixed) ? fixed.slice(1) : fixed;
  };
  return {
    toFraction: (value: number) => (value / scale - low) / (high - low),
    label,
  };
}

function drawGraph(report: Report, graph: GraphSpec, runLabel: string): void {
  const pointIsVisible = ({ x, y }: { x: number; y: number }) => Number.isFinite(x) && Number.isFinite(y) && (graph.yCap === undefined || Math.abs(y) <= graph.yCap);
  const points = graph.series.flatMap(({ data }) => data.filter(pointIsVisible));
  const label = (name: string, unit?: string) => `${name}${unit && !name.includes(`(${unit})`) && !name.includes(`[${unit}]`) ? ` (${unit})` : ''}`;
  const xText = label(graph.xLabel, graph.xUnit);
  const yText = label(graph.yLabel, graph.yUnit);
  const xLines = wrap(xText, BODY_WIDTH - 67, 9, true);
  const yLines = wrap(yText, BODY_WIDTH - 67, 9, true);
  const runLines = wrap(runLabel, BODY_WIDTH, 9);
  const titleLines = wrap(graph.title, BODY_WIDTH, 11, true);
  const baseHeight = titleLines.length * 16 + 5 + runLines.length * 14 + 6 + yLines.length * 12 + 6 + (points.length ? GRAPH_HEIGHT + 31 : 30) + xLines.length * 12;
  // Reserve the heading, labels and plot together; legends and notes may flow.
  report.room(baseHeight);
  report.heading(graph.title);
  report.paragraph(runLabel, 9, MUTED, false, 6);
  if (!points.length) {
    report.paragraph('No plottable saved points for this graph.', 10, MUTED);
  } else {
    const xs = axis(points.map(({ x }) => x));
    const ys = axis(points.map(({ y }) => y));
    const left = MARGIN + 66;
    const right = PAGE_WIDTH - MARGIN - 9;
    const width = right - left;
    const top = report.y - yLines.length * 12 - 6;
    const bottom = top - GRAPH_HEIGHT;
    yLines.forEach((line, index) => report.text(left, report.y - 8 - index * 12, line, 9, MUTED, true));
    for (let i = 0; i <= 4; i += 1) {
      const fraction = i / 4;
      const x = left + width * fraction;
      const y = bottom + GRAPH_HEIGHT * fraction;
      report.line(left, y, right, y, RULE, 0.45);
      report.line(x, bottom, x, bottom - 3, MUTED);
      report.text(x, bottom - 15, xs.label(fraction), 8, MUTED, false, 'center');
      report.text(left - 6, y - 3, ys.label(fraction), 8, MUTED, false, 'right');
    }
    report.line(left, bottom, right, bottom, MUTED, 0.8);
    report.line(left, bottom, left, top, MUTED, 0.8);
    xLines.forEach((line, index) => report.text(left + width / 2, bottom - 31 - index * 12, line, 9, MUTED, true, 'center'));
    const legend: Array<{ name: string; color: string; dash: string }> = [];
    if (graph.referenceX !== undefined) {
      const at = xs.toFraction(graph.referenceX);
      const name = `${graph.referenceLabel || 'Reference x'}: ${tick(graph.referenceX)}${graph.xUnit ? ` ${graph.xUnit}` : ''}`;
      if (at >= 0 && at <= 1) {
        const x = left + width * at;
        report.draw(`q [3 3] 0 d ${MUTED} RG 0.8 w ${number(x)} ${number(bottom)} m ${number(x)} ${number(top)} l S Q`);
        legend.push({ name, color: MUTED, dash: '[3 3]' });
      } else legend.push({ name: `${name} (outside the plotted range)`, color: MUTED, dash: '[3 3]' });
    }
    graph.series.forEach((series, i) => {
      const color = SERIES_COLORS[i % SERIES_COLORS.length];
      const dash = DASHES[(Math.floor(i / SERIES_COLORS.length) + (series.dashed ? 1 : 0)) % DASHES.length];
      legend.push({ name: `${series.name}${series.data.some(pointIsVisible) ? '' : ' (no plottable points)'}`, color, dash });
      let path: string[] = [];
      const flush = () => {
        if (path.length === 1) {
          const [x, y] = path[0].split(' ').map(Number);
          report.rect(x - 1.5, y - 1.5, 3, 3, color);
        } else if (path.length > 1) {
          const [first, ...rest] = path;
          report.draw(`q ${dash} 0 d ${color} RG 1.6 w ${first} m ${rest.map((point) => `${point} l`).join(' ')} S Q`);
        }
        path = [];
      };
      for (const point of series.data) {
        if (!pointIsVisible(point)) { flush(); continue; }
        if (point.breakBefore) flush();
        path.push(`${number(left + width * xs.toFraction(point.x))} ${number(bottom + GRAPH_HEIGHT * ys.toFraction(point.y))}`);
      }
      flush();
    });
    report.y = bottom - 31 - xLines.length * 12;
    for (const item of legend) {
      const lines = wrap(item.name, BODY_WIDTH - 38, 9);
      report.room(lines.length * 12);
      report.draw(`q ${item.dash} 0 d ${item.color} RG 1.6 w ${MARGIN} ${number(report.y - 6)} m ${MARGIN + 20} ${number(report.y - 6)} l S Q`);
      for (const line of lines) {
        report.text(MARGIN + 28, report.y - 9, line, 9);
        report.y -= 12;
      }
    }
    report.y -= 8;
    if (graph.yCap !== undefined) report.paragraph(`As in the simulation view, samples with absolute y above ${tick(graph.yCap)} are not plotted.`, 9, MUTED);
  }
  if (graph.description) report.paragraph(graph.description, 9.5, MUTED);
}

function encodePdf(pages: string[][]): Uint8Array<ArrayBuffer> {
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  pages.forEach((page, i) => {
    const content = [
      textCommand(MARGIN, PAGE_HEIGHT - 41, 'SimuVerse AI  /  Lab notebook', 10, ACCENT, true),
      `${RULE} RG 0.7 w ${MARGIN} ${PAGE_HEIGHT - 53} m ${PAGE_WIDTH - MARGIN} ${PAGE_HEIGHT - 53} l S`,
      ...page,
      `${RULE} RG 0.7 w ${MARGIN} 44 m ${PAGE_WIDTH - MARGIN} 44 l S`,
      textCommand(MARGIN, 29, 'Experiment report', 9, MUTED),
      textCommand(PAGE_WIDTH - MARGIN, 29, `Page ${i + 1} of ${pages.length}`, 9, MUTED, false, 'right'),
    ].join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  });
  // Content is ASCII, so JavaScript character offsets are also PDF byte offsets.
  const parts = ['%PDF-1.4\n'];
  const offsets: number[] = [];
  let bytes = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(bytes);
    const object = `${i + 1} 0 obj\n${body}\nendobj\n`;
    parts.push(object);
    bytes += object.length;
  });
  parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${bytes}\n%%EOF\n`);
  return new TextEncoder().encode(parts.join(''));
}

function resultsSummary(record: NotebookRecord): string[] {
  if (!record.snapshots.length) {
    return ['No runs or measurements were saved for this entry. No results are reported; the report lists the saved configuration and scientific assumptions only.'];
  }
  const lines: string[] = [];
  const runCounts = record.snapshots.reduce<Record<string, number>>((counts, snapshot) => {
    counts[snapshot.side] = (counts[snapshot.side] ?? 0) + 1;
    return counts;
  }, {});
  lines.push(`${record.snapshots.length} saved run${record.snapshots.length === 1 ? '' : 's'} (${Object.entries(runCounts).map(([side, count]) => `${scope(record, side as NotebookSnapshot['side'])}: ${count}`).join('; ')}). Values below are copied from the saved engine snapshots.`);
  const indexed = record.snapshots.map((snapshot, index) => ({ snapshot, index }));
  const shownRuns = indexed.length > 6 ? indexed.slice(-6) : indexed;
  if (shownRuns.length < indexed.length) {
    lines.push(`${indexed.length - shownRuns.length} earlier saved run${indexed.length - shownRuns.length === 1 ? ' is' : 's are'} preserved in Recorded evidence.`);
  }
  for (const { snapshot, index } of shownRuns) {
    const scopeLabel = scope(record, snapshot.side);
    if (!snapshot.measurements.length) {
      lines.push(`Run ${index + 1} (${scopeLabel}): no measurements recorded.`);
      continue;
    }
    const shown = snapshot.measurements.slice(0, 3).map((measurement) => `${measurement.label} = ${measurement.value}${measurement.unit ? ` ${measurement.unit}` : ''}`);
    const extra = snapshot.measurements.length > 3 ? `; +${snapshot.measurements.length - 3} more in Recorded evidence` : '';
    lines.push(`Run ${index + 1} (${scopeLabel}): ${shown.join('; ')}${extra}.`);
  }
  if (record.comparison) {
    const comparison = record.comparison;
    const metrics = comparison.metrics.slice(0, 5).map((metric) => {
      const parts = [metric.label];
      if (metric.delta !== undefined) parts.push(`B - A = ${metricText(metric.delta)}${metric.unit ? ` ${metric.unit}` : ''}`);
      if (metric.percent !== undefined) parts.push(`change ${metricText(metric.percent)}%`);
      return parts.join(', ');
    });
    if (metrics.length) {
      const more = comparison.metrics.length > 5 ? ` (+${comparison.metrics.length - 5} more in the comparison table)` : '';
      lines.push(`Comparison ${comparison.bLabel} vs ${comparison.aLabel}: ${comparison.headline} ${metrics.join('; ')}${more}.`);
    } else {
      lines.push(`Comparison ${comparison.bLabel} vs ${comparison.aLabel}: ${comparison.headline}`);
    }
  }
  return lines;
}

export function buildNotebookPdf(record: NotebookRecord): Uint8Array<ArrayBuffer> {
  const report = new Report();
  const plan = experimentPlan(record);
  const meta = getSimulation(record.simulationId);
  report.paragraph(record.title, 28, INK, true);
  report.paragraph(`${record.subject}  /  ${record.difficulty}  /  ${record.kind === 'comparison' ? 'Comparison' : 'Single experiment'}  /  ${record.status === 'completed' ? 'Completed' : 'In progress'}`, 10.5, ACCENT, true);
  report.paragraph(`Simulation: ${simulationTitle(record)}\nCreated: ${visibleDate(record.createdAt)}   Updated: ${visibleDate(record.updatedAt)}`, 9.5, MUTED);
  report.heading('Results summary', true);
  for (const line of resultsSummary(record)) report.paragraph(line, 10, INK, false, 4);
  report.y -= 3;
  report.heading('Experiment plan', true);
  if (record.prompt) report.section('Prompt', record.prompt);
  report.section('Overview', plan.overview);
  if (record.overview.trim() && record.overview !== meta?.description && record.overview !== plan.overview) {
    report.section('Saved overview note', record.overview);
  }
  report.list('Objectives', plan.objectives);
  const storedObjectives = record.objectives.filter((item) => !plan.objectives.includes(item));
  if (storedObjectives.length) report.list('Additional saved objectives', storedObjectives);
  report.section('Prediction question', plan.predictionQuestion);
  if (record.predictionQuestion.trim() && record.predictionQuestion !== plan.predictionQuestion) {
    report.section('Saved prediction prompt', record.predictionQuestion);
  }
  report.list('Assumptions', record.assumptions);
  if (record.formulas.length) {
    report.heading('Governing equations');
    report.table(['Name', 'Equation', 'Notes'], record.formulas.map(({ label, latex, note }) => [label, readableFormula(latex), note ?? '']), [0.23, 0.39, 0.38]);
  }
  report.section('Method', record.snapshots.length
    ? 'Measurements come from the simulation at the parameter settings shown for each recorded run. The plots use saved samples; connecting lines guide the eye and do not add readings. These are model outputs, not physical measurements.'
      + (record.comparison ? ' The comparison subtracts A from B and only shows relative changes for eligible metrics.' : '')
    : 'This entry records a configuration only. No run is reconstructed for this report.');
  report.heading('Student reflection', true);
  report.section('Hypothesis', record.progress.hypothesis);
  report.section('Observations', record.progress.observations);
  report.section('Notes', record.progress.notes);
  report.section('Conclusion', record.progress.conclusion);
  if (record.evaluation) {
    const { verdict, summary, misconceptions } = record.evaluation;
    report.section(`Evaluation: ${verdict}`, summary);
    report.list('Misconceptions', misconceptions);
  }
  if (record.challenge) {
    const { title, instructions, criteria, outcome, completed } = record.challenge;
    report.section(`Challenge: ${title}`, `${completed ? 'Completed' : 'Not completed'}\n${instructions}`);
    report.list('Success criteria', criteria);
    if (outcome) report.section('Challenge outcome', outcome);
  }
  if (record.comparison) {
    const { aLabel, bLabel, headline, independent, controlled, metrics, limitations } = record.comparison;
    report.heading('Comparison evidence', true);
    report.paragraph(`A: ${aLabel}\nB: ${bLabel}`);
    report.paragraph(headline);
    report.list('Independent variables', independent.map((key) => parameterInfo(record, key).label));
    report.list('Controlled variables', controlled.map((key) => parameterInfo(record, key).label));
    report.table(['Measurement', 'B - A', 'Unit', 'B / A', 'Change (%)'], metrics.map((m) => [m.label, metricText(m.delta), m.unit ?? '', metricText(m.ratio), metricText(m.percent)]), [0.35, 0.16, 0.14, 0.15, 0.2]);
    report.list('Comparison limitations', limitations);
  }
  const combined = combinedGraphs(record);
  if (combined.length) {
    report.heading('Combined A/B comparison graphs', true);
    report.paragraph('Overlays use only graphs saved for both sides with identical axes, units, clipping and series names. Each overlay shares one scale across A and B.', 9.5, MUTED);
    for (const item of combined) drawGraph(report, item.graph, item.note);
  }
  report.heading('Recorded evidence', true);
  report.paragraph(record.snapshots.length ? 'Tables and plots use the saved snapshots, not a new simulation run.' : 'No measurements or plots were recorded for this entry.', 10, MUTED);
  if (!record.snapshots.length) {
    report.heading('Saved parameters');
    report.table(['Parameter', 'Saved value', 'Unit'], parameterRows(record, record.params), [0.35, 0.44, 0.21]);
  }
  for (const [index, snapshot] of record.snapshots.entries()) {
    const runLabel = `Run ${index + 1}  /  ${scope(record, snapshot.side)}  /  ${visibleDate(snapshot.at)}`;
    report.heading(runLabel);
    if (snapshot.summary) report.paragraph(snapshot.summary);
    report.table(['Parameter', 'Recorded value', 'Unit'], parameterRows(record, snapshot.params), [0.35, 0.44, 0.21]);
    if (snapshot.measurements.length) {
      report.table(['Measurement', 'Value', 'Unit', 'Detail'], snapshot.measurements.map(({ label, value, unit, hint }) => [label, value, unit ?? '', hint ?? '']), [0.29, 0.21, 0.13, 0.37]);
    } else report.paragraph('No measurements recorded for this run.', 10, MUTED);
    for (const graph of snapshot.graphs) drawGraph(report, graph, runLabel);
  }
  const limitations = [
    ...(record.comparison?.limitations ?? []),
    'All values in this report are deterministic model outputs from the saved snapshots, not physical laboratory measurements.',
    'Conclusions apply only to the recorded configuration; parameter values or model effects that were not saved are not evidence.',
  ];
  report.list('Scientific limitations', [...new Set(limitations)]);
  if (record.changes.length) {
    report.heading('Parameter change history', true);
    report.table(['Changed at (UTC)', 'Scope', 'Parameters'], record.changes.map((change) => [visibleDate(change.at), change.side ? `Side ${change.side.toUpperCase()}` : 'Experiment', parameterRows(record, change.params).map(([label, value, unit]) => `${label}: ${value}${unit ? ` ${unit}` : ''}`).join('\n')]), [0.3, 0.15, 0.55]);
  }
  if (record.explanations.length) {
    report.heading('Saved Copilot explanations', true);
    for (const item of record.explanations) {
      const snapshot = record.snapshots.find(({ id }) => id === item.snapshotId);
      report.heading(`${item.mode === 'live' ? 'Live AI' : 'Demo mode'}  /  ${visibleDate(item.at)}`);
      report.paragraph(snapshot ? `Scope: Run ${record.snapshots.indexOf(snapshot) + 1}, ${scope(record, snapshot.side)} (${visibleDate(snapshot.at)})` : `Scope: ${item.snapshotId || 'Experiment'}`, 9.5, MUTED);
      report.paragraph(item.question, 10.5, INK, true);
      report.paragraph(item.answer);
    }
  }
  return encodePdf(report.pages);
}

function csvCell(value: string | number): string {
  let text = String(value);
  const numberLike = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*$/i.test(text);
  if (typeof value === 'string' && !numberLike && /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/u.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildNotebookCsv(record: NotebookRecord): string {
  const rows: Array<Array<string | number>> = [];
  const row = (cells: Array<string | number>) => [...cells, ...Array<string>(17 - cells.length).fill('')];
  rows.push(['section', 'snapshot_id', 'side', 'recorded_at', 'label', 'value', 'unit', 'detail', 'graph_id', 'graph_title', 'series', 'x', 'y', 'x_label', 'x_unit', 'y_label', 'y_unit']);
  rows.push(row(['experiment', '', '', record.updatedAt, 'title', record.title]));
  rows.push(row(['experiment', '', '', record.createdAt, 'simulation', record.simulationId]));
  const addParams = (params: NotebookRecord['params'], prefix: string[]) => {
    for (const [key, value] of Object.entries(params)) {
      const { label, unit } = parameterInfo(record, key);
      rows.push(row(['parameter', ...prefix, key, value, unit ?? '', label]));
    }
  };
  if (!record.snapshots.length) addParams(record.params, ['', '', '']);
  for (const snapshot of record.snapshots) {
    const prefix = [snapshot.id, snapshot.side, snapshot.at];
    rows.push(row(['snapshot', ...prefix, 'summary', snapshot.summary]));
    addParams(snapshot.params, prefix);
    for (const { label, value, unit, hint } of snapshot.measurements) rows.push(row(['measurement', ...prefix, label, value, unit ?? '', hint ?? '']));
    for (const graph of snapshot.graphs) for (const series of graph.series) for (const { x, y } of series.data) {
      rows.push(row(['graph-point', ...prefix, '', '', '', '', graph.id, graph.title, series.name, x, y, graph.xLabel, graph.xUnit ?? '', graph.yLabel, graph.yUnit ?? '']));
    }
  }
  for (const { label, delta, ratio, percent, unit } of record.comparison?.metrics ?? []) {
    if (delta !== undefined) rows.push(row(['comparison', '', 'b-a', '', label, delta, unit ?? '', 'Difference (B - A)']));
    if (ratio !== undefined) rows.push(row(['comparison', '', 'b/a', '', label, ratio, '', 'Ratio (B / A)']));
    if (percent !== undefined) rows.push(row(['comparison', '', 'b/a', '', label, percent, '%', 'Relative change']));
  }
  return rows.map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
