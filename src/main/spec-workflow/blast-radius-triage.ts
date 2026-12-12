import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {basename, join} from 'node:path';
import {resolveCustomSpecRoot} from './brownfield-onboarder.ts';

export type BlastRadiusTier = 'T0' | 'T1' | 'T2' | 'T3';

export interface TriageInput {
  readonly requestText: string;
  readonly touchedFilesEstimate?: number;
  readonly touchesInterfaceOrSchema?: boolean;
  readonly touchesAuthSecurityOrBilling?: boolean;
  readonly introducesNewDependency?: boolean;
  readonly touchesUiFlow?: boolean;
  readonly isGreenfield?: boolean;
}

export interface BlastRadiusTriageResult {
  readonly tier: BlastRadiusTier;
  readonly actors: readonly string[];
  readonly requiresDesignDoc: boolean;
  readonly requiresCouncilMeeting: boolean;
  readonly requiresPrototype: boolean;
  readonly requiresPocScore: boolean;
  readonly requiresHumanSignOff: boolean;
  readonly rationale: readonly string[];
}

export function classifyBlastRadius(
  input: TriageInput,
): BlastRadiusTriageResult {
  const lower = input.requestText.toLowerCase();
  const rationale: string[] = [];

  const isAuthSec =
    input.touchesAuthSecurityOrBilling ||
    /\b(auth|oauth|jwt|rbac|permission|billing|payment|secret|credential|migration|drop table)\b|鉴权|权限|资金|支付|密钥|破坏性迁移/.test(
      lower,
    );
  const isGreenfield =
    input.isGreenfield ||
    /\b(greenfield|from scratch|new project|0->1|0→1)\b|从\s*0\s*到\s*1|从零|新立项|重构核心/.test(
      lower,
    );
  const isNewDep =
    input.introducesNewDependency ||
    /\b(new dependency|adopt|replace framework|migrate to)\b|引入新依赖|新技术栈|框架选型/.test(
      lower,
    );
  const isSchemaOrCrossMod =
    input.touchesInterfaceOrSchema ||
    (input.touchedFilesEstimate ?? 0) >= 4 ||
    /\b(schema|sqlite|state machine|concurrency|worktree|protocol|cross-module|api contract)\b|跨模块|状态机|表结构|并发|契约/.test(
      lower,
    );
  const isUiFlow =
    input.touchesUiFlow ||
    /\b(ui|page|dashboard|modal|drawer|layout|canvas|interaction)\b|页面|交互|原型|界面|弹窗|抽屉/.test(
      lower,
    );

  if (isAuthSec || isGreenfield) {
    if (isAuthSec) rationale.push('命中鉴权/安全/资金或破坏性迁移高敏边界');
    if (isGreenfield) rationale.push('属于 0→1 新立项或核心架构重构');
    return {
      tier: 'T3',
      actors: [
        'chief-supervisor',
        'pm-analyst',
        'architect-lead',
        'independent-critic',
        'qa-visual-verifier',
      ],
      requiresDesignDoc: true,
      requiresCouncilMeeting: true,
      requiresPrototype: isUiFlow || isGreenfield,
      requiresPocScore: isNewDep || isGreenfield,
      requiresHumanSignOff: true,
      rationale,
    };
  }

  if (isSchemaOrCrossMod || isNewDep) {
    if (isSchemaOrCrossMod)
      rationale.push('涉及跨模块接口、状态机、并发或持久化结构');
    if (isNewDep)
      rationale.push('引入新依赖或技术选型，须执行限时 PoC 6 维评分');
    return {
      tier: 'T2',
      actors: [
        'chief-supervisor',
        'pm-analyst',
        'architect-lead',
        'independent-critic',
      ],
      requiresDesignDoc: true,
      requiresCouncilMeeting: true,
      requiresPrototype: isUiFlow,
      requiresPocScore: isNewDep,
      requiresHumanSignOff: true,
      rationale,
    };
  }

  if ((input.touchedFilesEstimate ?? 2) <= 1 && !isUiFlow) {
    rationale.push('单文件局部小修，不触及接口契约与表结构，走 T0 直通内环');
    return {
      tier: 'T0',
      actors: ['chief-supervisor', 'core-builder'],
      requiresDesignDoc: false,
      requiresCouncilMeeting: false,
      requiresPrototype: false,
      requiresPocScore: false,
      requiresHumanSignOff: false,
      rationale,
    };
  }

  rationale.push('单模块向后兼容增量特性，产出精简变更包并经 1 轮异构冷审');
  return {
    tier: 'T1',
    actors: ['chief-supervisor', 'pm-analyst', 'independent-critic'],
    requiresDesignDoc: false,
    requiresCouncilMeeting: false,
    requiresPrototype: isUiFlow,
    requiresPocScore: false,
    requiresHumanSignOff: false,
    rationale,
  };
}

export interface Layer1GroundingCitation {
  readonly probe: 'layout' | 'scripts' | 'docs' | 'vcs';
  readonly citation: string;
  readonly fact: string;
}

export interface Layer1GroundingReport {
  readonly workspacePath: string;
  readonly projectName: string;
  readonly isGitRepo: boolean;
  readonly specRootRel: string;
  readonly topDirectories: readonly string[];
  readonly scripts: Readonly<Record<string, string>>;
  readonly existingSpecDocs: readonly string[];
  readonly citations: readonly Layer1GroundingCitation[];
  readonly durationMs: number;
}

export function runLayer1Grounding(
  workspacePath: string,
): Layer1GroundingReport {
  const started = Date.now();
  const projectName = basename(workspacePath) || workspacePath;
  const specRootRel = resolveCustomSpecRoot(workspacePath);
  const citations: Layer1GroundingCitation[] = [];

  // Probe 1: directory boundaries
  const topDirectories: string[] = [];
  if (existsSync(workspacePath)) {
    for (const ent of readdirSync(workspacePath, {withFileTypes: true})) {
      if (
        ent.isDirectory() &&
        !ent.name.startsWith('.') &&
        ent.name !== 'node_modules'
      ) {
        topDirectories.push(ent.name);
      }
    }
  }
  citations.push({
    probe: 'layout',
    citation: `${projectName}/:1`,
    fact: `Top directories: [${topDirectories.slice(0, 10).join(', ')}]`,
  });

  // Probe 2: build & test scripts
  let scripts: Record<string, string> = {};
  const pkgPath = join(workspacePath, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const raw = readFileSync(pkgPath, 'utf8');
      const parsed = JSON.parse(raw) as {
        readonly scripts?: Record<string, string>;
      };
      scripts = parsed.scripts ?? {};
      const scriptLine =
        raw.split(/\r?\n/).findIndex(l => l.includes('"scripts"')) + 1;
      citations.push({
        probe: 'scripts',
        citation: `package.json:${Math.max(1, scriptLine)}`,
        fact: `Scripts: [${Object.keys(scripts).join(', ')}]`,
      });
    } catch {
      // ignore invalid package.json
    }
  }

  // Probe 3: existing docs under custom spec root
  const existingSpecDocs: string[] = [];
  const specAbs = join(workspacePath, specRootRel);
  if (existsSync(specAbs)) {
    for (const ent of readdirSync(specAbs, {withFileTypes: true})) {
      if (ent.isFile() && ent.name.endsWith('.md')) {
        existingSpecDocs.push(`${specRootRel}/${ent.name}`);
      }
    }
    citations.push({
      probe: 'docs',
      citation: `${specRootRel}/:1`,
      fact: `Existing baseline docs: [${existingSpecDocs.join(', ')}]`,
    });
  }

  // Probe 4: non-destructive VCS state (never auto-runs git init)
  const isGitRepo = existsSync(join(workspacePath, '.git'));
  citations.push({
    probe: 'vcs',
    citation: isGitRepo ? '.git/HEAD:1' : `${projectName}/:1`,
    fact: isGitRepo
      ? 'Git repository detected'
      : 'Non-Git folder workspace (isGitRepo=false)',
  });

  return {
    workspacePath,
    projectName,
    isGitRepo,
    specRootRel,
    topDirectories,
    scripts,
    existingSpecDocs,
    citations,
    durationMs: Date.now() - started,
  };
}
