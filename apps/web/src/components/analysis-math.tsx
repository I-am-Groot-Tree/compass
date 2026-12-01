import { createElement, type ReactElement } from "react";

export type ExtractedMathEntry = {
  tex: string;
  display: boolean;
};

export const MATH_SENTINEL_PREFIX = "\uE000COMPASS_MATH:";
export const MATH_SENTINEL_SUFFIX = "\uE001";

const LATEX_COMMAND_HINT =
  /\\(?:text|textbf|textit|mathrm|mathbf|mathit|operatorname|sum|prod|int|iint|oint|lim|frac|dfrac|tfrac|sqrt|left|right|begin|end|times|cdot|div|pm|mp|approx|neq|ne|leq|le|geq|ge|ll|gg|sim|simeq|equiv|propto|alpha|beta|gamma|delta|Delta|epsilon|varepsilon|zeta|eta|theta|Theta|iota|kappa|lambda|Lambda|mu|nu|xi|Xi|pi|Pi|rho|sigma|Sigma|tau|upsilon|phi|varphi|Phi|chi|psi|Psi|omega|Omega|bar|hat|tilde|overline|underline|vec|infty|partial|nabla|log|ln|exp|sin|cos|tan|max|min|sup|inf|arg|dots|cdots|ldots|in|notin|subset|subseteq|cup|cap|to|rightarrow|Rightarrow|leftrightarrow|Leftrightarrow|forall|exists|langle|rangle)\b/;

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && source[i] === "\\"; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findUnescaped(source: string, needle: string, from: number): number {
  let pos = from;
  while (pos < source.length) {
    const idx = source.indexOf(needle, pos);
    if (idx === -1) return -1;
    if (!isEscaped(source, idx)) return idx;
    pos = idx + 1;
  }
  return -1;
}

function findMatchingBracket(source: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\\" && i + 1 < source.length) {
      i += 1;
      continue;
    }
    if (ch === "\n" && source[i + 1] === "\n") return -1;
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findInlineDollarClose(source: string, start: number): number {
  if (start >= source.length) return -1;
  if (/\s/.test(source[start])) return -1;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\n") return -1;
    if (ch === "\\" && i + 1 < source.length) {
      i += 1;
      continue;
    }
    if (ch === "$") {
      if (i === start) return -1;
      if (/\s/.test(source[i - 1])) return -1;
      if (i + 1 < source.length && /[0-9$]/.test(source[i + 1])) return -1;
      return i;
    }
  }
  return -1;
}

function makeSentinel(entries: ExtractedMathEntry[], tex: string, display: boolean): string {
  const id = entries.length;
  entries.push({ tex: tex.trim(), display });
  return "`" + MATH_SENTINEL_PREFIX + id + MATH_SENTINEL_SUFFIX + "`";
}

export function extractMathExpressions(source: string): {
  markdown: string;
  entries: ExtractedMathEntry[];
} {
  const entries: ExtractedMathEntry[] = [];
  let out = "";
  let i = 0;

  while (i < source.length) {
    // 1. Preserve fenced code blocks (``` or ~~~ at start of line)
    if (i === 0 || source[i - 1] === "\n") {
      const fenceMatch = source.slice(i).match(/^[ ]{0,3}(`{3,}|~{3,})/);
      if (fenceMatch) {
        const fence = fenceMatch[1];
        const fenceChar = fence[0];
        const fenceLen = fence.length;
        const lineEnd = source.indexOf("\n", i);
        if (lineEnd === -1) {
          out += source.slice(i);
          break;
        }
        let cursor = lineEnd + 1;
        let closeEnd = source.length;
        while (cursor < source.length) {
          const nextNl = source.indexOf("\n", cursor);
          const line = nextNl === -1 ? source.slice(cursor) : source.slice(cursor, nextNl);
          const closeRe = new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
          if (closeRe.test(line)) {
            closeEnd = nextNl === -1 ? source.length : nextNl + 1;
            break;
          }
          if (nextNl === -1) break;
          cursor = nextNl + 1;
        }
        out += source.slice(i, closeEnd);
        i = closeEnd;
        continue;
      }
    }

    // 2. Preserve inline code spans (`...`)
    if (source[i] === "`") {
      let ticks = 1;
      while (i + ticks < source.length && source[i + ticks] === "`") ticks += 1;
      const delim = "`".repeat(ticks);
      let close = i + ticks;
      let found = -1;
      while (close < source.length) {
        const idx = source.indexOf(delim, close);
        if (idx === -1) break;
        const beforeOk = idx === i + ticks || source[idx - 1] !== "`";
        const afterOk = idx + ticks >= source.length || source[idx + ticks] !== "`";
        if (beforeOk && afterOk) {
          found = idx;
          break;
        }
        close = idx + 1;
      }
      if (found !== -1) {
        out += source.slice(i, found + ticks);
        i = found + ticks;
        continue;
      }
      out += delim;
      i += ticks;
      continue;
    }

    // 3. Display math: \[ ... \]
    if (source[i] === "\\" && source[i + 1] === "[" && !isEscaped(source, i)) {
      const close = findUnescaped(source, "\\]", i + 2);
      if (close !== -1) {
        const inner = source.slice(i + 2, close);
        if (inner.trim().length > 0) {
          out += makeSentinel(entries, inner, true);
          i = close + 2;
          continue;
        }
      }
    }

    // 4. Inline math: \( ... \)
    if (source[i] === "\\" && source[i + 1] === "(" && !isEscaped(source, i)) {
      const close = findUnescaped(source, "\\)", i + 2);
      if (close !== -1) {
        const inner = source.slice(i + 2, close);
        if (inner.trim().length > 0) {
          out += makeSentinel(entries, inner, false);
          i = close + 2;
          continue;
        }
      }
    }

    // 5. Display math: $$ ... $$
    if (source[i] === "$" && source[i + 1] === "$" && !isEscaped(source, i)) {
      const close = findUnescaped(source, "$$", i + 2);
      if (close !== -1) {
        const inner = source.slice(i + 2, close);
        if (inner.trim().length > 0) {
          out += makeSentinel(entries, inner, true);
          i = close + 2;
          continue;
        }
      }
    }

    // 6. Inline math: $ ... $ (with currency protection)
    if (source[i] === "$" && source[i + 1] !== "$" && !isEscaped(source, i)) {
      const close = findInlineDollarClose(source, i + 1);
      if (close !== -1) {
        const inner = source.slice(i + 1, close);
        if (inner.trim().length > 0) {
          out += makeSentinel(entries, inner, false);
          i = close + 1;
          continue;
        }
      }
    }

    // 7. Bare display bracket math emitted without backslashes: [ \text{...}=\sum_i ... ]
    if (source[i] === "[" && !isEscaped(source, i) && source[i + 1] !== "^") {
      const close = findMatchingBracket(source, i);
      if (close !== -1) {
        const nextChar = source[close + 1] ?? "";
        const isMarkdownLink = nextChar === "(" || nextChar === "[" || nextChar === ":";
        if (!isMarkdownLink) {
          const inner = source.slice(i + 1, close);
          if (LATEX_COMMAND_HINT.test(inner)) {
            out += makeSentinel(entries, inner, true);
            i = close + 1;
            continue;
          }
        }
      }
    }

    out += source[i];
    i += 1;
  }

  return { markdown: out, entries };
}

export function matchMathSentinel(text: string): number | null {
  if (!text.startsWith(MATH_SENTINEL_PREFIX) || !text.endsWith(MATH_SENTINEL_SUFFIX)) {
    return null;
  }
  const raw = text.slice(MATH_SENTINEL_PREFIX.length, -MATH_SENTINEL_SUFFIX.length);
  if (!/^\d+$/.test(raw)) return null;
  return Number(raw);
}

// --- LaTeX to MathML AST ---

export type MathNode =
  | { type: "row"; children: MathNode[] }
  | { type: "mi"; value: string; normal?: boolean }
  | { type: "mn"; value: string }
  | { type: "mo"; value: string; stretchy?: boolean; largeop?: boolean }
  | { type: "mtext"; value: string }
  | { type: "mspace"; width: string }
  | { type: "mfrac"; num: MathNode; den: MathNode }
  | { type: "msqrt"; body: MathNode }
  | { type: "mroot"; body: MathNode; index: MathNode }
  | { type: "msub"; base: MathNode; sub: MathNode }
  | { type: "msup"; base: MathNode; sup: MathNode }
  | { type: "msubsup"; base: MathNode; sub: MathNode; sup: MathNode }
  | { type: "munder"; base: MathNode; under: MathNode }
  | { type: "mover"; base: MathNode; over: MathNode }
  | { type: "munderover"; base: MathNode; under: MathNode; over: MathNode }
  | { type: "mtable"; rows: MathNode[][] }
  | { type: "mstyle"; variant: "bold" | "normal" | "italic"; children: MathNode[] };

const GREEK_MAP: Record<string, string> = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  varpi: "ϖ",
  rho: "ρ",
  varrho: "ϱ",
  sigma: "σ",
  varsigma: "ς",
  tau: "τ",
  upsilon: "υ",
  phi: "ϕ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
};

const SYMBOL_OP_MAP: Record<string, string> = {
  times: "×",
  cdot: "·",
  div: "÷",
  pm: "±",
  mp: "∓",
  approx: "≈",
  neq: "≠",
  ne: "≠",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ll: "≪",
  gg: "≫",
  sim: "∼",
  simeq: "≃",
  cong: "≅",
  equiv: "≡",
  propto: "∝",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  subseteq: "⊆",
  supset: "⊃",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  to: "→",
  rightarrow: "→",
  leftarrow: "←",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  leftrightarrow: "↔",
  Leftrightarrow: "⇔",
  mapsto: "↦",
  forall: "∀",
  exists: "∃",
  partial: "∂",
  nabla: "∇",
  dots: "…",
  ldots: "…",
  cdots: "⋯",
  vdots: "⋮",
  ddots: "⋱",
  emptyset: "∅",
  varnothing: "∅",
  angle: "∠",
  perp: "⊥",
  parallel: "∥",
  star: "⋆",
  circ: "∘",
  bullet: "•",
  oplus: "⊕",
  otimes: "⊗",
  land: "∧",
  lor: "∨",
  lnot: "¬",
  neg: "¬",
  therefore: "∴",
  because: "∵",
  langle: "⟨",
  rangle: "⟩",
  lceil: "⌈",
  rceil: "⌉",
  lfloor: "⌊",
  rfloor: "⌋",
  mid: "|",
  vert: "|",
  Vert: "‖",
  "|": "‖",
  "{": "{",
  "}": "}",
  "%": "%",
  _: "_",
  $: "$",
  "&": "&",
  "#": "#",
};

const BIG_OPERATORS: Record<string, string> = {
  sum: "∑",
  prod: "∏",
  coprod: "∐",
  int: "∫",
  iint: "∬",
  iiint: "∭",
  oint: "∮",
  bigcup: "⋃",
  bigcap: "⋂",
  bigoplus: "⨁",
  bigotimes: "⨂",
};

const LIMIT_WORDS = new Set(["lim", "limsup", "liminf", "max", "min", "sup", "inf", "arg"]);

const FUNCTION_WORDS = new Set([
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "log",
  "ln",
  "exp",
  "det",
  "dim",
  "gcd",
  "hom",
  "ker",
  "deg",
  "Pr",
  "mod",
]);

const ACCENTS: Record<string, string> = {
  bar: "¯",
  overline: "¯",
  hat: "^",
  widehat: "^",
  tilde: "~",
  widetilde: "~",
  vec: "→",
  dot: "˙",
  ddot: "¨",
};

const SPACE_WIDTHS: Record<string, string> = {
  ",": "0.167em",
  ":": "0.222em",
  ";": "0.278em",
  "!": "-0.167em",
  " ": "0.25em",
  quad: "1em",
  qquad: "2em",
};

const IGNORED_DIRECTIVES = new Set([
  "displaystyle",
  "textstyle",
  "scriptstyle",
  "scriptscriptstyle",
  "limits",
  "nolimits",
  "big",
  "Big",
  "bigg",
  "Bigg",
  "bigl",
  "bigr",
  "Bigl",
  "Bigr",
  "biggl",
  "biggr",
]);

function isUnderOverBase(node: MathNode): boolean {
  if (node.type === "mo" && node.largeop) return true;
  if (node.type === "mi" && node.normal && LIMIT_WORDS.has(node.value)) return true;
  return false;
}

class LatexParser {
  private pos = 0;

  constructor(
    private readonly src: string,
    private readonly display: boolean,
  ) {}

  parseAll(): MathNode {
    const nodes = this.parseSequence([]);
    return this.wrapRow(nodes);
  }

  private wrapRow(nodes: MathNode[]): MathNode {
    if (nodes.length === 1) return nodes[0];
    return { type: "row", children: nodes };
  }

  private skipSpaces() {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) {
      this.pos += 1;
    }
  }

  private peek(): string {
    return this.src[this.pos] ?? "";
  }

  private readCommandName(): string {
    // Assumes current char is '\'
    this.pos += 1;
    if (this.pos >= this.src.length) return "";
    const ch = this.src[this.pos];
    if (/[a-zA-Z]/.test(ch)) {
      const start = this.pos;
      while (this.pos < this.src.length && /[a-zA-Z]/.test(this.src[this.pos])) {
        this.pos += 1;
      }
      return this.src.slice(start, this.pos);
    }
    this.pos += 1;
    return ch;
  }

  private readBracedRaw(): string {
    this.skipSpaces();
    if (this.peek() !== "{") {
      if (this.pos >= this.src.length) return "";
      const ch = this.src[this.pos];
      this.pos += 1;
      return ch;
    }
    this.pos += 1;
    let depth = 1;
    let out = "";
    while (this.pos < this.src.length && depth > 0) {
      const ch = this.src[this.pos];
      if (ch === "\\" && this.pos + 1 < this.src.length) {
        const next = this.src[this.pos + 1];
        if (next === "{" || next === "}" || next === "\\" || next === "%" || next === "_") {
          out += next;
          this.pos += 2;
          continue;
        }
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          this.pos += 1;
          break;
        }
      }
      out += ch;
      this.pos += 1;
    }
    return out;
  }

  private readDelimiter(): string {
    this.skipSpaces();
    const ch = this.peek();
    if (ch === ".") {
      this.pos += 1;
      return "";
    }
    if (ch === "\\") {
      const cmd = this.readCommandName();
      return SYMBOL_OP_MAP[cmd] ?? cmd;
    }
    if (ch) {
      this.pos += 1;
      return ch;
    }
    return "";
  }

  private parseArg(): MathNode {
    this.skipSpaces();
    if (this.pos >= this.src.length) return { type: "row", children: [] };
    if (this.peek() === "{") {
      this.pos += 1;
      const children = this.parseSequence(["}"]);
      if (this.peek() === "}") this.pos += 1;
      return this.wrapRow(children);
    }
    // Single-token argument (matches TeX: \frac12, w_i, \frac{a}2)
    return this.parseAtom(true);
  }

  private parseOptionalBracketArg(): MathNode | null {
    this.skipSpaces();
    if (this.peek() !== "[") return null;
    this.pos += 1;
    const children = this.parseSequence(["]"]);
    if (this.peek() === "]") this.pos += 1;
    return this.wrapRow(children);
  }

  private parseSequence(stopTokens: string[]): MathNode[] {
    const items: MathNode[] = [];
    while (this.pos < this.src.length) {
      this.skipSpaces();
      if (this.pos >= this.src.length) break;
      const ch = this.peek();
      if (stopTokens.includes(ch)) break;
      if (stopTokens.includes("\\right") && this.src.startsWith("\\right", this.pos)) {
        const after = this.src[this.pos + 6] ?? "";
        if (!/[a-zA-Z]/.test(after)) break;
      }
      if (stopTokens.includes("\\end") && this.src.startsWith("\\end", this.pos)) {
        const after = this.src[this.pos + 4] ?? "";
        if (!/[a-zA-Z]/.test(after)) break;
      }
      if (stopTokens.includes("\\\\") && this.src.startsWith("\\\\", this.pos)) {
        break;
      }
      if (ch === "}") {
        // Unmatched closing brace; consume to avoid infinite loop
        this.pos += 1;
        continue;
      }
      const node = this.parseScriptedAtom();
      if (node) items.push(node);
    }
    return items;
  }

  private parseScriptedAtom(): MathNode | null {
    const base = this.parseAtom(false);
    if (!base) return null;
    let sub: MathNode | null = null;
    let sup: MathNode | null = null;

    while (this.pos < this.src.length) {
      this.skipSpaces();
      const ch = this.peek();
      if (ch === "_" && !sub) {
        this.pos += 1;
        sub = this.parseArg();
      } else if (ch === "^" && !sup) {
        this.pos += 1;
        sup = this.parseArg();
      } else if (ch === "'") {
        let primes = "";
        while (this.peek() === "'") {
          primes += "′";
          this.pos += 1;
        }
        const primeNode: MathNode = { type: "mo", value: primes };
        sup = sup ? { type: "row", children: [sup, primeNode] } : primeNode;
      } else {
        break;
      }
    }

    if (!sub && !sup) return base;
    const useUnderOver = this.display && isUnderOverBase(base);
    if (sub && sup) {
      return useUnderOver
        ? { type: "munderover", base, under: sub, over: sup }
        : { type: "msubsup", base, sub, sup };
    }
    if (sub) {
      return useUnderOver ? { type: "munder", base, under: sub } : { type: "msub", base, sub };
    }
    return useUnderOver ? { type: "mover", base, over: sup! } : { type: "msup", base, sup: sup! };
  }

  private parseAtom(singleToken: boolean): MathNode {
    this.skipSpaces();
    if (this.pos >= this.src.length) return { type: "row", children: [] };
    const ch = this.peek();

    if (ch === "{") {
      this.pos += 1;
      const children = this.parseSequence(["}"]);
      if (this.peek() === "}") this.pos += 1;
      return this.wrapRow(children);
    }

    if (ch === "\\") {
      return this.parseCommand();
    }

    if (/[0-9]/.test(ch)) {
      if (singleToken) {
        this.pos += 1;
        return { type: "mn", value: ch };
      }
      const start = this.pos;
      while (this.pos < this.src.length && /[0-9.]/.test(this.src[this.pos])) {
        this.pos += 1;
      }
      return { type: "mn", value: this.src.slice(start, this.pos) };
    }

    if (/[a-zA-Z]/.test(ch)) {
      this.pos += 1;
      return { type: "mi", value: ch };
    }

    // CJK or non-ASCII text directly inside math
    if (/[^\x00-\x7F]/.test(ch)) {
      if (singleToken) {
        this.pos += 1;
        return { type: "mtext", value: ch };
      }
      const start = this.pos;
      while (
        this.pos < this.src.length &&
        /[^\x00-\x7F]/.test(this.src[this.pos]) &&
        !/[\s_^\\{}]/.test(this.src[this.pos])
      ) {
        this.pos += 1;
      }
      return { type: "mtext", value: this.src.slice(start, this.pos) };
    }

    this.pos += 1;
    if (ch === "-") return { type: "mo", value: "−" };
    if (ch === "*") return { type: "mo", value: "∗" };
    return { type: "mo", value: ch };
  }

  private parseCommand(): MathNode {
    const cmd = this.readCommandName();
    if (!cmd) return { type: "row", children: [] };

    if (IGNORED_DIRECTIVES.has(cmd)) {
      return { type: "row", children: [] };
    }

    if (cmd in SPACE_WIDTHS) {
      return { type: "mspace", width: SPACE_WIDTHS[cmd] };
    }

    if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac" || cmd === "cfrac") {
      const num = this.parseArg();
      const den = this.parseArg();
      return { type: "mfrac", num, den };
    }

    if (cmd === "sqrt") {
      const index = this.parseOptionalBracketArg();
      const body = this.parseArg();
      return index ? { type: "mroot", body, index } : { type: "msqrt", body };
    }

    if (cmd === "text" || cmd === "textrm" || cmd === "mbox" || cmd === "operatorname") {
      return { type: "mtext", value: this.readBracedRaw() };
    }

    if (cmd === "mathrm") {
      const inner = this.parseArg();
      return { type: "mstyle", variant: "normal", children: [inner] };
    }

    if (cmd === "mathbf" || cmd === "textbf" || cmd === "boldsymbol" || cmd === "bm") {
      const inner = this.parseArg();
      return { type: "mstyle", variant: "bold", children: [inner] };
    }

    if (cmd === "mathit" || cmd === "textit") {
      const inner = this.parseArg();
      return { type: "mstyle", variant: "italic", children: [inner] };
    }

    if (cmd in ACCENTS) {
      const base = this.parseArg();
      return {
        type: "mover",
        base,
        over: { type: "mo", value: ACCENTS[cmd], stretchy: cmd === "overline" },
      };
    }

    if (cmd === "underline") {
      const base = this.parseArg();
      return {
        type: "munder",
        base,
        under: { type: "mo", value: "_", stretchy: true },
      };
    }

    if (cmd === "left") {
      const open = this.readDelimiter();
      const body = this.parseSequence(["\\right"]);
      let close = "";
      if (this.src.startsWith("\\right", this.pos)) {
        this.pos += 6;
        close = this.readDelimiter();
      }
      const children: MathNode[] = [];
      if (open) children.push({ type: "mo", value: open, stretchy: true });
      children.push(...body);
      if (close) children.push({ type: "mo", value: close, stretchy: true });
      return { type: "row", children };
    }

    if (cmd === "begin") {
      return this.parseEnvironment();
    }

    if (cmd in BIG_OPERATORS) {
      return { type: "mo", value: BIG_OPERATORS[cmd], largeop: true };
    }

    if (LIMIT_WORDS.has(cmd) || FUNCTION_WORDS.has(cmd)) {
      return { type: "mi", value: cmd, normal: true };
    }

    if (cmd === "infty") {
      return { type: "mi", value: "∞", normal: true };
    }

    if (cmd in GREEK_MAP) {
      const isUpper = cmd[0] === cmd[0].toUpperCase();
      return { type: "mi", value: GREEK_MAP[cmd], normal: isUpper };
    }

    if (cmd in SYMBOL_OP_MAP) {
      return { type: "mo", value: SYMBOL_OP_MAP[cmd] };
    }

    return { type: "mtext", value: cmd };
  }

  private parseEnvironment(): MathNode {
    const env = this.readBracedRaw().trim();
    if (env === "array") {
      // Skip column alignment specification like {lcr}
      this.readBracedRaw();
    }

    const rows: MathNode[][] = [];
    let currentRow: MathNode[] = [];

    while (this.pos < this.src.length) {
      const cellNodes = this.parseSequence(["&", "\\\\", "\\end"]);
      currentRow.push(this.wrapRow(cellNodes));

      this.skipSpaces();
      if (this.peek() === "&") {
        this.pos += 1;
        continue;
      }
      if (this.src.startsWith("\\\\", this.pos)) {
        this.pos += 2;
        this.parseOptionalBracketArg();
        rows.push(currentRow);
        currentRow = [];
        continue;
      }
      if (this.src.startsWith("\\end", this.pos)) {
        this.pos += 4;
        this.readBracedRaw();
        break;
      }
      break;
    }

    if (currentRow.length > 0 && !(currentRow.length === 1 && isEmptyRow(currentRow[0]))) {
      rows.push(currentRow);
    }

    const table: MathNode = { type: "mtable", rows };
    const fences: Record<string, [string, string]> = {
      cases: ["{", ""],
      pmatrix: ["(", ")"],
      bmatrix: ["[", "]"],
      Bmatrix: ["{", "}"],
      vmatrix: ["|", "|"],
      Vmatrix: ["‖", "‖"],
    };
    const fence = fences[env];
    if (!fence) return table;

    const children: MathNode[] = [];
    if (fence[0]) children.push({ type: "mo", value: fence[0], stretchy: true });
    children.push(table);
    if (fence[1]) children.push({ type: "mo", value: fence[1], stretchy: true });
    return { type: "row", children };
  }
}

function isEmptyRow(node: MathNode): boolean {
  return node.type === "row" && node.children.length === 0;
}

export function parseLatexToMathAst(tex: string, display = false): MathNode {
  return new LatexParser(tex, display).parseAll();
}

function renderMathNode(node: MathNode, key: string): ReactElement {
  switch (node.type) {
    case "row":
      return createElement(
        "mrow",
        { key },
        node.children.map((child, idx) => renderMathNode(child, `${key}-${idx}`)),
      );
    case "mi":
      return createElement(
        "mi",
        node.normal ? { key, mathvariant: "normal" } : { key },
        node.value,
      );
    case "mn":
      return createElement("mn", { key }, node.value);
    case "mo": {
      const props: Record<string, string | boolean> = { key };
      if (node.stretchy) props.stretchy = "true";
      if (node.largeop) props.largeop = "true";
      return createElement("mo", props, node.value);
    }
    case "mtext":
      return createElement("mtext", { key }, node.value);
    case "mspace":
      return createElement("mspace", { key, width: node.width });
    case "mfrac":
      return createElement(
        "mfrac",
        { key },
        renderMathNode(node.num, `${key}-n`),
        renderMathNode(node.den, `${key}-d`),
      );
    case "msqrt":
      return createElement("msqrt", { key }, renderMathNode(node.body, `${key}-b`));
    case "mroot":
      return createElement(
        "mroot",
        { key },
        renderMathNode(node.body, `${key}-b`),
        renderMathNode(node.index, `${key}-i`),
      );
    case "msub":
      return createElement(
        "msub",
        { key },
        renderMathNode(node.base, `${key}-b`),
        renderMathNode(node.sub, `${key}-s`),
      );
    case "msup":
      return createElement(
        "msup",
        { key },
        renderMathNode(node.base, `${key}-b`),
        renderMathNode(node.sup, `${key}-p`),
      );
    case "msubsup":
      return createElement(
        "msubsup",
        { key },
        renderMathNode(node.base, `${key}-b`),
        renderMathNode(node.sub, `${key}-s`),
        renderMathNode(node.sup, `${key}-p`),
      );
    case "munder":
      return createElement(
        "munder",
        { key },
        renderMathNode(node.base, `${key}-b`),
        renderMathNode(node.under, `${key}-u`),
      );
    case "mover":
      return createElement(
        "mover",
        { key },
        renderMathNode(node.base, `${key}-b`),
        renderMathNode(node.over, `${key}-o`),
      );
    case "munderover":
      return createElement(
        "munderover",
        { key },
        renderMathNode(node.base, `${key}-b`),
        renderMathNode(node.under, `${key}-u`),
        renderMathNode(node.over, `${key}-o`),
      );
    case "mtable":
      return createElement(
        "mtable",
        { key },
        node.rows.map((row, r) =>
          createElement(
            "mtr",
            { key: `${key}-r${r}` },
            row.map((cell, c) =>
              createElement(
                "mtd",
                { key: `${key}-r${r}-c${c}` },
                renderMathNode(cell, `${key}-r${r}-c${c}-n`),
              ),
            ),
          ),
        ),
      );
    case "mstyle": {
      const styleProps =
        node.variant === "bold"
          ? { key, style: { fontWeight: 700 } }
          : node.variant === "normal"
            ? { key, mathvariant: "normal" }
            : { key, style: { fontStyle: "italic" } };
      return createElement(
        "mstyle",
        styleProps,
        node.children.map((child, idx) => renderMathNode(child, `${key}-${idx}`)),
      );
    }
  }
}

export function MathFormula({ tex, display }: { tex: string; display: boolean }) {
  const ast = parseLatexToMathAst(tex, display);
  const mathElement = createElement(
    "math",
    {
      xmlns: "http://www.w3.org/1998/Math/MathML",
      display: display ? "block" : "inline",
    },
    renderMathNode(ast, "root"),
  );

  if (display) {
    return (
      <span className="analysis-math-block" role="math" aria-label={tex} tabIndex={0}>
        {mathElement}
      </span>
    );
  }
  return (
    <span className="analysis-math-inline" role="math" aria-label={tex}>
      {mathElement}
    </span>
  );
}
