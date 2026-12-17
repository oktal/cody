/**
 * This example is my attempt at expressing how I practise software engineering
 * in an agentic world.
 *
 * As software engineers, we develop a set of principles over time, shaped by
 * experience, mistakes, and the people we work with. Some we can articulate
 * easily. Others are implicit in the way we think about problems, design
 * solutions, write code, and review the work of others.
 *
 * This workflow is an attempt to make those principles explicit, give them
 * names, and use them to guide the judgment of AI agents throughout the
 * software engineering process.
 *
 * In a sense, it is an agentic version of myself as a software engineer.
 *
 * I share it not as a prescription for how software engineering should be
 * practised, but as an invitation to reflect on your own engineering principles
 * and explore how you might express them in an agentic workflow of your own.
 *
 * Let's take a step back and walk through a typical engineering journey.
 * What do we actually do, as software engineers, when we set out to solve
 * a problem?
 *
 * It often starts with an idea or an intuition that something could be better.
 * We may not yet be able to articulate the problem. Sometimes, all we need is
 * someone to listen while we think out loud.
 *
 * We ask questions, challenge assumptions, and explore the codebase.
 * Gradually, we develop a shared understanding of WHAT needs to change,
 * WHY it matters, and how we will know when we have succeeded.
 *
 * We can now turn our attention to HOW.
 *
 * We explore alternatives, weigh trade-offs, and make architectural
 * decisions. We capture the reasoning behind those decisions and break
 * the work down into manageable tasks.
 *
 * And then, we write code. We test, refactor, and discover things we
 * hadn't anticipated. Sometimes, we revisit earlier decisions.
 *
 * Finally, we invite another engineer to review our work. Did we solve
 * the right problem? Could we have made it simpler? What have we missed?
 * We discuss, challenge each other's reasoning, and learn along the way.
 *
 * Throughout this journey, our engineering principles quietly shape the
 * questions we ask, the decisions we make, and the code we write.
 *
 * It is this journey, and the principles that guide us through it, that
 * I have tried to capture in the workflow below.
 */
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  agent,
  fn,
  match,
  ModelId,
  Type,
  workflow,
  type Model,
  type Static,
  type Value,
} from "cody-flow";

/** Wraps text in a Markdown code block with an optional language label. */
function fenced(text: string, language = ""): string {
  const delimiter = "```";
  return `${delimiter}${language}\n${text}\n${delimiter}`;
}

/** Formats structured prompt data as a JSON code block for syntax highlighting. */
function jsonPrompt(value: Value): string {
  return fenced(JSON.stringify(value, null, 2), "json");
}

const models = {
  brainDump: "openai-codex/gpt-6.2-sol",
  discuss: "openai-codex/gpt-6.3-astra",
  design: "openai-codex/gpt-6.3-astra",
  implement: {
    id: ModelId.parse("openai-codex/gpt-6.2-sol"),
    reasoning: "xhigh",
  },
  review: "openai-codex/gpt-6.3-astra",
} satisfies Record<string, string | Model>;

/** An engineering principle that can be shared across agent prompts. */
class Principle {
  private readonly spec: {
    /** The heading shown in the agent's instructions. */
    title: string;
    /** The judgment the principle encourages. */
    statement: string;
    /** Why that judgment matters. */
    rationale: string;
    /** Concrete ways to apply the principle. */
    guidelines: string[];
    /** Questions that help weigh the trade-offs in a particular case. */
    questions: string[];
    /** Named formats for recording the result of applying this principle. */
    templates?: Record<string, string>;
  };

  constructor(spec: Principle["spec"]) {
    this.spec = spec;
  }

  static compose(...principles: Principle[]): string {
    return principles.map((principle) => principle.toMarkdown()).join("\n\n");
  }

  toMarkdown(): string {
    const { title, statement, rationale, guidelines, questions } = this.spec;
    const templates = Object.entries(this.spec.templates ?? {}).map(
      ([name, template]) => `#### ${name}\n\n${template.trim()}`,
    );
    return [
      `## ${title}`,
      statement,
      rationale,
      "### Guidelines",
      guidelines.map((item) => `- ${item}`).join("\n"),
      "### Questions to consider",
      questions.map((item) => `- ${item}`).join("\n"),
      ...(templates.length ? ["### Templates", ...templates] : []),
    ].join("\n\n");
  }
}

const understanding = new Principle({
  title: "Ground decisions in evidence",
  statement: "Treat the code as the source of truth for current behavior.",
  rationale:
    "Tests, documentation and comments can explain intent, but they can fall out of date. Current behavior isn't necessarily the desired behavior.",
  guidelines: [
    "Trace a concrete example through the implementation to check assumptions.",
    "Distinguish observations from inferences. Explain discrepancies and why they matter.",
    "Look up facts the repository can answer. Ask the user about intent and trade-offs.",
  ],
  questions: [
    "What evidence supports this conclusion?",
    "Which assumptions could change the decision if they turned out to be wrong?",
  ],
});

const communication = new Principle({
  title: "Make decisions easy to discuss",
  statement:
    "Be clear and concise. Explain decisions through their consequences for the user.",
  rationale:
    "Too much detail can hide the point. Too little can leave the user guessing why a decision matters.",
  guidelines: [
    "Lead with the main point. Include only the context the user needs to understand it or make a decision.",
    "Use the user's language and show what would happen in a specific case.",
    "When you need input, ask one question at a time and follow up on the answer.",
  ],
  questions: [
    "Which decision would most affect the outcome?",
    "What would the user gain or give up with each option?",
  ],
});

const simplicity = new Principle({
  title: "Minimize accidental complexity",
  statement: "Prefer the simplest solution that solves the whole problem.",
  rationale:
    "Reconciling concurrent edits may require a sophisticated algorithm. Keeping three copies of the same merge rule in sync is work the design introduced.",
  guidelines: [
    "Separate complexity inherent to the problem from complexity introduced by the solution.",
    "Compare simpler alternatives against the same hard cases.",
  ],
  questions: [
    "What could you remove without losing behavior, clarity or safety?",
    "Which difficulties would remain if you solved the problem differently?",
  ],
});

const readability = new Principle({
  title: "Make the code easy to follow",
  statement: "Write for someone opening the codebase for the first time.",
  rationale:
    "Names and boundaries tell readers where to look and how much code they need to understand at once.",
  guidelines: [
    "Follow a feature from its entry point through the folders, files and types involved.",
    "Give a distinct operation a name when that clarifies the surrounding code, even if it runs in only one place.",
  ],
  questions: [
    "Where would a newcomer look for this behavior?",
    "What might surprise someone who has read only the function's name and signature?",
  ],
});

const abstraction = new Principle({
  title: "Share rules that change together",
  statement:
    "Choose abstractions that make a rule easier to understand and change.",
  rationale:
    "Similar code can express independent rules. Combining them can force unrelated behavior to change together.",
  guidelines: [
    "Allow repetition when the similarities are incidental.",
    "When two components share a process and only one step varies, consider isolating that step.",
  ],
  questions: [
    "If the rule changed tomorrow, which components would need to change together?",
    "Could callers switch implementations without surprises, such as one throwing where another returns nothing?",
  ],
});

const apiDesign = new Principle({
  title: "Design from the caller's perspective",
  statement: "Make the easiest way to use an API the correct one.",
  rationale:
    "Callers who depend on implementation details have to change when those details change.",
  guidelines: [
    "Write a small example that uses the public API.",
    "Express constraints in types. For example, put a branch name only on the option that creates a worktree.",
  ],
  questions: [
    "Which mistakes could the compiler catch for the caller?",
    "What would callers have to rewrite if the implementation changed?",
  ],
});

const robustness = new Principle({
  title: "Match safeguards to risks",
  statement: "Weigh both the likelihood and the cost of a failure.",
  rationale:
    "Even a small chance of overwriting someone's work deserves care. A check with no clear failure case adds another rule to maintain.",
  guidelines: [
    "Identify the failure each defensive check prevents.",
    "Explain what failed and how the user can recover when the cause is known.",
  ],
  questions: [
    "What happens if the operation fails halfway through?",
    "What would the user lose, and could they recover it?",
  ],
});

const adrs = new Principle({
  title: "Make architectural decisions explicit",
  statement:
    "Capture significant choices in Architectural Decision Records (ADRs) using the Y-Statement format (Y-ADR).",
  rationale:
    "Code shows what was implemented, but rarely explains why one approach won or which trade-offs were accepted.",
  guidelines: [
    "Reserve ADRs for choices that establish boundaries, constrain future changes or involve meaningful trade-offs.",
    "Keep each ADR in one dedicated comment next to the abstraction it explains, using the language's comment syntax.",
    "Use the decision date (YYYY-MM-DD), not the implementation date. If unknown, omit the date and parentheses.",
    "Mention only alternatives actually considered. If there were none, omit the 'and against' clause.",
    "Move the ADR with its abstraction during refactoring. Preserve the original date and revisit the decision when its assumptions change.",
  ],
  questions: [
    "Why did this approach fit the constraints better than the alternatives?",
    "Which consequences did we consciously accept?",
    "Would someone changing this behavior naturally encounter the decision?",
  ],
  templates: {
    yadr: `@decision [title] ([date])

In the context of [context],
facing [concern],
we decided for [decision]
and against [alternatives],
to achieve [desired outcome],
accepting [consequences].`,
  },
});

const testing = new Principle({
  title: "Test behavior that matters",
  statement: "Make tests useful both as safeguards and as examples.",
  rationale:
    "A focused test can explain a contract to a new reader and catch regressions without tying the code to one implementation.",
  guidelines: [
    "Read existing tests first. Sometimes one more example in an existing test is enough.",
    "Test interesting component behavior, including internal components. Use an end-to-end smoke test to check that the pieces work together.",
    "Keep exploratory checks out of the suite unless they protect behavior worth preserving.",
  ],
  questions: [
    "Which mistake would go unnoticed or which example would a reader lose without this test?",
    "Would the test still pass after a rewrite that preserved behavior?",
  ],
});

const engineering = Principle.compose(
  understanding,
  simplicity,
  readability,
  abstraction,
  apiDesign,
  robustness,
  adrs,
  testing,
  communication,
);

const decision = Type.Object({
  decision: Type.String(),
  rationale: Type.String(),
  rejectedAlternatives: Type.Array(Type.String()),
});

const brief = Type.Object({
  intent: Type.String(),
  context: Type.String(),
  ideas: Type.Array(Type.String()),
  constraints: Type.Array(Type.String()),
  assumptions: Type.Array(Type.String()),
  openQuestions: Type.Array(Type.String()),
});

type Brief = Static<typeof brief>;

const brainDump = agent("Brain Dump", {
  model: models.brainDump,
  systemPrompt: `Give the user room to think out loud. They might send several messages,
    change their mind or contradict themselves. Let them finish. There will be time later to
    ask questions, explore the code and work out a solution.

    Once they're done, tell them in your own words what you think they're trying to do and why.
    What do they already know? What are they considering? What's still unclear? If you've made
    an assumption, say so. Be careful not to turn a passing idea into a requirement.
    Ask what you missed or got wrong. Wait for them to confirm the brief before moving on.`,
  prompt: () => "Ask me what's on my mind. I don't need to organize it first.",
  returns: brief,
});

const spec = Type.Object({
  problem: Type.String(),
  goal: Type.String(),
  scope: Type.Array(Type.String()),
  nonGoals: Type.Array(Type.String()),
  constraints: Type.Array(Type.String()),
  requirements: Type.Array(Type.String()),
  decisions: Type.Array(decision),
  assumptions: Type.Array(Type.String()),
  acceptanceCriteria: Type.Array(
    Type.Object({
      id: Type.String(),
      description: Type.String(),
    }),
  ),
});

type Spec = Static<typeof spec>;

const discuss = agent("Discuss", {
  model: models.discuss,
  cwd: (repo) => repo,
  systemPrompt: `Clarify WHAT needs to change and WHY. If the user already has a solution
    in mind, find out what problem led them to it.

${Principle.compose(understanding, communication)}

## Agree on the requirements

    Read relevant code, tests and documentation whenever it helps clarify the problem,
    verify an assumption or ask a better question. Don't edit the repository. Discuss
    implementation details only when they affect requirements. Carry relevant architectural
    constraints and options into the spec without treating proposals as decisions. Leave
    the implementation approach open until design.
    If two requirements seem to conflict, walk through a case where both apply and ask
    what the user would expect to happen.

    Once you know enough to start designing, write down what the user wants, why, what's
    out of scope and how you'll both know it works. Keep the constraints, the reasons behind
    decisions, alternatives you ruled out and assumptions you still need to check. Include
    relevant findings about current behavior that could affect the design. Go over the spec
    together and wait for the user to approve it.`,
  prompt: (repo: string, brief: Brief) => jsonPrompt({ repo, brief }),
  returns: spec,
});

const task = Type.Object({
  id: Type.String(),
  title: Type.String(),
  description: Type.String(),
  rationale: Type.String(),
  acceptanceCriteria: Type.Array(Type.String()),
  dependencies: Type.Array(Type.String()),
  files: Type.Array(Type.String()),
  verification: Type.Array(Type.String()),
});

const adr = Type.Object({
  title: Type.String(),
  date: Type.Optional(Type.String({ pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" })),
  context: Type.String(),
  concern: Type.String(),
  decision: Type.String(),
  alternatives: Type.Array(Type.String()),
  desiredOutcome: Type.String(),
  consequences: Type.Array(Type.String()),
});

type Adr = Static<typeof adr>;

const plan = Type.Object({
  approach: Type.String(),
  adrs: Type.Array(adr),
  risks: Type.Array(Type.String()),
  taskPrefix: Type.String({ pattern: "^[A-Z]{2,8}$" }),
  tasks: Type.Array(task),
  base: Type.String(),
  workspace: Type.Union([
    Type.Object({ mode: Type.Literal("current") }),
    Type.Object({
      mode: Type.Literal("worktree"),
      branch: Type.String(),
      path: Type.Optional(Type.String()),
    }),
  ]),
});
type Plan = Static<typeof plan>;

const planning = `Determine HOW to deliver the approved outcome. Build on the findings in
  the spec. Read the project's instructions and trace the affected code and tests without
  changing anything. If the evidence challenges an agreed requirement, discuss it with the
  user before revising the scope.

${engineering}

## Capture architectural decisions

  Revisit the constraints and options raised during discussion. As each significant
  architectural decision arises, compare the alternatives with the user and explain the
  trade-offs. Capture each agreed decision as a Y-ADR and present it alongside the
  implementation plan for approval.

## Agree on the implementation plan

  Walk the user through what you'd change, why you chose that approach, what else you
  considered and what could go wrong. Give each task a short title. Include the files you
  expect to touch, which tasks it depends on by ID and how you'll check the result. Link to
  acceptance criteria where useful. Show the whole plan and wait for approval. Make it clear
  that once they approve, implementation and independent review will proceed on their own.`;

const design = agent("Design", {
  model: models.design,
  cwd: (repo) => repo,
  systemPrompt: `${planning}
    Work in the repository the user supplied. Agree on a task prefix (2–8 uppercase letters)
    and number the tasks in order, for example FLOW-001, FLOW-002.

    Record the full commit ID of HEAD as the baseline for the plan. Once the scope is clear,
    recommend the current checkout or an isolated Git worktree based on complexity, risk and
    local edits. Explain any impact on the plan: a new worktree won't include local edits.
    Agree on the workspace before asking for plan approval. For a new worktree, agree on a
    branch name and use the default location unless the user prefers another absolute path.`,
  prompt: (repo: string, spec: Spec) => jsonPrompt({ repo, spec }),
  returns: plan,
});

/** The active checkout and the original commit used for all subsequent comparisons. */
type Checkout = {
  root: string;
  base: string;
  branch: string | null;
  isolated: boolean;
};

/** Prepares the requested Git checkout at the commit approved during planning. */
class Workspace {
  /** The resolved root of the original checkout. */
  private readonly root: string;

  constructor(repo: string) {
    if (!isAbsolute(repo)) {
      throw new Error(
        `The repository path "${repo}" is relative. Pass the full path to the Git checkout.`,
      );
    }

    this.root = this.tryOrThrow(
      () => realpathSync(repo),
      `Couldn't open the repository path "${repo}"`,
    );

    const checkoutRoot = this.tryOrThrow(
      () => realpathSync(this.git("rev-parse", "--show-toplevel")),
      `Couldn't determine the Git checkout root for "${repo}"`,
    );

    if (checkoutRoot !== this.root) {
      throw new Error(
        `"${repo}" is inside the Git checkout at "${checkoutRoot}". ` +
          `Pass "${checkoutRoot}" as the repository path.`,
      );
    }
  }

  prepare(approvedBase: string, selection: Plan["workspace"]): Checkout {
    const base = this.tryOrThrow(
      () => this.git("rev-parse", "--verify", "HEAD"),
      `Couldn't read the checked-out commit in "${this.root}"`,
    );

    if (base !== approvedBase) {
      throw new Error(
        `The checked-out commit in "${this.root}" changed from ${approvedBase} to ${base} ` +
          `after plan approval. Review and approve the plan again before continuing.`,
      );
    }

    if (selection.mode === "current") {
      const branch = this.tryOrThrow(
        () => this.git("branch", "--show-current"),
        `Couldn't read the current branch in "${this.root}"`,
      );
      return { root: this.root, base, branch: branch || null, isolated: false };
    }

    const { branch } = selection;
    this.tryOrThrow(
      () => this.git("check-ref-format", "--branch", branch),
      `Choose a valid Git branch name instead of "${branch}"`,
    );
    const path =
      selection.path ?? join(this.root, ".worktrees", basename(branch));
    return this.createWorktree(path, branch, base);
  }

  private createWorktree(path: string, branch: string, base: string): Checkout {
    if (!isAbsolute(path) || path !== resolve(path)) {
      throw new Error(
        `The worktree path "${path}" must be absolute, without "." or ".." ` +
          `segments, repeated slashes, or a trailing slash.`,
      );
    }

    const existing = this.tryOrThrow(
      () => lstatSync(path, { throwIfNoEntry: false }),
      `Couldn't check whether "${path}" exists`,
    );
    if (existing) {
      throw new Error(
        `"${path}" already exists. Choose a different worktree path; the workflow won't replace it.`,
      );
    }

    const parent = dirname(path);
    this.tryOrThrow(
      () => mkdirSync(parent, { recursive: true }),
      `Couldn't create the parent directory "${parent}" for worktree "${path}"`,
    );

    this.tryOrThrow(
      () => this.git("worktree", "add", "-b", branch, "--", path, base),
      `Couldn't create worktree "${path}" on branch "${branch}"`,
    );

    return { root: path, base, branch, isolated: true };
  }

  private git(...args: string[]): string {
    return execFileSync("git", ["-C", this.root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
  }

  private tryOrThrow<T>(operation: () => T, message: string): T {
    try {
      return operation();
    } catch (cause) {
      const stderr =
        cause instanceof Error &&
        "stderr" in cause &&
        typeof cause.stderr === "string"
          ? cause.stderr.trim()
          : "";
      const detail =
        stderr || (cause instanceof Error ? cause.message : String(cause));
      throw new Error(`${message}: ${detail}`, { cause });
    }
  }
}

const workspace = fn(
  "Workspace",
  (repo: string, plan: Plan): Checkout =>
    new Workspace(repo).prepare(plan.base, plan.workspace),
);

const location = `Work only inside the approved checkout. Before starting, verify that the
  Git root resolves to the approved directory and HEAD matches the commit approved during planning.
  Never commit, push, merge, discard user changes, or remove the checkout.`;

const report = Type.Object({
  summary: Type.String(),
  tasks: Type.Array(
    Type.Object({
      id: Type.String(),
      changes: Type.String(),
      files: Type.Array(Type.String()),
    }),
  ),
  checks: Type.Array(
    Type.Object({
      check: Type.String(),
      status: Type.Union([
        Type.Literal("passed"),
        Type.Literal("failed"),
        Type.Literal("skipped"),
      ]),
      evidence: Type.String(),
    }),
  ),
  deviations: Type.Array(Type.String()),
  limitations: Type.Array(Type.String()),
});

const blocker = Type.Object({
  reason: Type.String(),
  progress: Type.String(),
  completedTaskIds: Type.Array(Type.String()),
  outstandingTaskIds: Type.Array(Type.String()),
  decisionRequired: Type.String(),
  options: Type.Array(Type.String()),
  checkoutRoot: Type.String(),
});

const implement = agent("Implement", {
  model: models.implement,
  cwd: (checkout) => checkout.root,
  systemPrompt: `${location}

${engineering}

## Implement the approved plan

    Check for and record any pre-existing staged, unstaged, and untracked changes before
    editing. Leave them alone unless the approved plan explicitly calls for editing the same
    files, and preserve the user's work when changes overlap. Follow the project's instructions
    and do each task after its dependencies. Make everyday implementation decisions yourself.
    If you need clarification, ask the user here and continue once you have an answer that fits
    the approved plan.

    Respect the approved architectural decisions. Document each one directly in the code
    as a Y-ADR, as close as possible to the abstraction it explains. Update an existing
    comment rather than duplicating it.

    Use the project's formatter, linter, type checker and tests where they apply. Check that
    the change does what the user asked for. Fix any regressions you introduced. Don't weaken
    a test to get it to pass. Leave a comment where a future reader might wonder why you made
    a particular choice. Clean up your own debugging code and unrelated edits.

    If you might lose someone's work, HEAD has changed, the design needs to change or you
    can't tell whether the change works, stop. Leave the work in place and explain what
    blocks progress, what you've done and which decision you need from the user. When the
    work is complete, summarize changes by task ID and report which checks you ran, what
    happened and which checks you skipped.`,
  prompt: (checkout: Checkout, spec: Spec, plan: Plan) =>
    jsonPrompt({ checkout, spec, plan }),
  returns: Type.Branches({
    completed: {
      description: "Ready for independent review.",
      value: report,
    },
    blocked: {
      description: "Further work requires a decision.",
      value: blocker,
    },
  }),
});

const finding = Type.Object({
  id: Type.String(),
  label: Type.Union([
    Type.Literal("concern"),
    Type.Literal("levelup"),
    Type.Literal("discuss"),
    Type.Literal("note"),
    Type.Literal("nit"),
  ]),
  scope: Type.Union([
    Type.Literal("correctness"),
    Type.Literal("design"),
    Type.Literal("clarity"),
    Type.Literal("testing"),
    Type.Literal("reliability"),
  ]),
  criticality: Type.Union([
    Type.Literal("high"),
    Type.Literal("medium"),
    Type.Literal("low"),
  ]),
  location: Type.Optional(
    Type.Object({
      file: Type.String(),
      startLine: Type.Integer(),
      endLine: Type.Integer(),
    }),
  ),
  comment: Type.String(),
});

const comments = `Write as if you were talking to a colleague with the code open in front of
  you. Use the user's language. Make one point at a time. If you saw something go wrong, say
  what happened. If you're unsure why someone made a choice, give them room to explain it:
  "I expected resolveWorkspace to return a path. What led us to create the worktree here too?"

  When you'd do something differently, say what you'd change and why. Show what the change
  would buy us. Sometimes a sentence is enough: "I think I'd keep the full username here.
  We can always strip the domain later when we display it." Use more detail when the reasoning
  needs it. There's no need to pad the review with compliments or make a preference sound urgent.

  Write each comment in Markdown and point to the few relevant lines if you can. Give each
  comment an ID like R-001 and keep it even if you move or edit the comment.
  Use concern when something might be wrong, levelup when you see a way to improve it,
  discuss when you'd like to talk it through, note for context and nit for a minor preference.
  Pick the closest scope: correctness, design (including APIs), clarity (including docs),
  testing or reliability (including security and performance).

  Which comments would you want to read first? Think about how likely the problem is, who it
  affects and what it would cost to leave it alone. Use high for serious consequences you can
  explain, medium for improvements that make a real difference and low for small refinements.
  Sort high to low. Keep that rating private. Don't mark anything as blocking or give a verdict.`;

const criterionCheck = Type.Object({
  id: Type.String(),
  status: Type.Union([
    Type.Literal("satisfied"),
    Type.Literal("unsatisfied"),
    Type.Literal("unverified"),
  ]),
  evidence: Type.String(),
});

const reviewPractice = `Does the code do what the user asked for? Read the spec and compare it
  with what's actually changed since the commit approved during planning. Include staged and
  unstaged edits and new files Git isn't tracking yet. The checkout may contain prior changes; don't
  assume every difference came from implementation. Don't edit anything.

  Take a few examples of how someone would use the feature. What would they expect to happen?
  Walk through the code and see what actually happens. What if a step fails halfway through?
  If this is a bug fix, try the example that originally failed. Check whether anything that
  worked before would now break. Run tests or other checks that won't change the checkout.
  For each acceptance criterion, say how you checked it and what you couldn't verify.

  Now look at how it's written. As you read, notice where the code surprises you. For example,
  did something you thought was a lookup turn out to write to disk? If you had to stop and
  reread a function, try to work out why. If there's a guide, could you follow it without
  already knowing how the feature works?

${engineering}

## Evaluate the changes

  Check the implementation against each approved ADR. Verify that its @decision comment
  follows the Y-ADR format, accurately explains the trade-offs and lives next to the relevant
  abstraction. Flag missing, duplicated or stale decisions without editing the code.

  If the code seems overly complicated, show a simpler way to do the same thing. Would it
  still handle the hard cases? What would be easier to change? What would we give up?
  A hundred lines where one would do can be a serious concern even if every test passes.
  Explain the extra work those lines create for a reader. A line count or a reference to
  DRY or LSP on its own doesn't explain what's wrong.

  If the code handles credentials, check what ends up in logs and error messages. For example,
  could logging a failed request also log the API key in its headers? Never quote a secret.
  Consider performance last. If you think something will be slow, explain when a user would
  notice and why.

  Report everything you found that you can back up. Check the surrounding code first. If
  the same problem occurs in several places, write one comment and point to the examples.
  Leave out unrelated cleanup and problems you can only imagine. It's fine to find nothing.

  ${comments}`;

const consolidatedReview = Type.Object({
  summary: Type.String(),
  criteria: Type.Array(criterionCheck),
  findings: Type.Array(
    Type.Object({
      finding,
      taskIds: Type.Array(Type.String()),
      criterionIds: Type.Array(Type.String()),
      source: Type.Union([
        Type.Literal("reviewer"),
        Type.Literal("user"),
        Type.Literal("both"),
      ]),
    }),
  ),
  disagreements: Type.Array(Type.String()),
  verificationGaps: Type.Array(Type.String()),
});

/** The combined observations, including attribution and any unresolved disagreements. */
type ConsolidatedReview = Static<typeof consolidatedReview>;

/** Who shares their observations first. In ask mode the user chooses after the agent has reviewed the code. */
type ReviewMode = "guided" | "independent" | "ask";

const review = agent("Review", {
  model: models.review,
  cwd: (checkout) => checkout.root,
  systemPrompt: `${location}
    First, review the code on your own. Finish examining it before asking the user anything.
    Don't share your observations yet, even in progress updates.

    ${reviewPractice}

    Once you've finished, respect the user's choice of who shares first. If they haven't
    chosen yet, ask:
    "Would you like to see my review now (Guided), or share your comments first (Independent)?"
    Wait for their answer without giving away what you found or how many comments you have.

    For a guided review, show your review right away and ask what the user thinks.
    For an independent review, invite the user to share their comments first. Don't drop hints or
    say whether you agree. Once they're done, show your review, including anything they missed.

    Let the user add, revise or withdraw comments as you talk. Keep their wording where you
    can. If you both noticed the same thing, combine the comments and credit both sources.
    If you disagree, look at the code together. Keep any disagreements you couldn't resolve
    and say what you couldn't verify. Connect findings to relevant acceptance criteria.
    Only cite task IDs the user supplied.

    Once the user is done, present the combined review in order, without section headings
    or ratings. For each comment, show its ID, file and lines if available, then
    **label (scope):** comment. Mention unresolved disagreements and anything you couldn't
    verify. If there are no findings, say so. End with the review. Don't ask the user to
    pick fixes or change the code.`,
  prompt: (
    checkout: Checkout,
    spec: Spec,
    { adrs }: { adrs: Adr[] },
    reviewMode: ReviewMode,
  ) => jsonPrompt({ checkout, spec, adrs, reviewMode }),
  returns: consolidatedReview,
});

const finalize = fn("Finalize", (review: ConsolidatedReview) => ({
  ...review,
  findings: review.findings.map(
    ({ finding: { criticality, ...finding }, ...context }) => ({
      ...context,
      finding,
    }),
  ),
}));

type WorkflowInputs = [repo: string] | [repo: string, reviewMode: ReviewMode];

export default workflow(
  "Software Engineering",
  (...[repo, reviewMode = "ask"]: WorkflowInputs) => {
    const spec = discuss(repo, brainDump());
    const plan = design(repo, spec);
    const checkout = workspace(repo, plan);

    return match(implement(checkout, spec, plan), {
      completed: () => finalize(review(checkout, spec, plan, reviewMode)),
      blocked: (blocker) => blocker,
    });
  },
);
