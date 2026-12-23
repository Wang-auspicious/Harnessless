import type {RequirementSpecWorkflow} from '../../../shared/spec-workflow.ts';
import type {TestPlan} from '../../../shared/testing-types.ts';
import {readAcceptancePlan} from './acceptance-plan.ts';

type Suite = Pick<TestPlan, 'framework' | 'files' | 'double'>;
export type BotVerification = (suite: Suite) => boolean;

function suiteKey(suite: Suite) {
  return JSON.stringify([suite.framework, ...suite.files]);
}

export function workflowTestPlan(
  workflow: RequirementSpecWorkflow,
  sessionId: string,
) {
  const plan = readAcceptancePlan(
    workflow.acceptancePlan,
    workflow.requirements.map(item => item.reqId),
  );
  const {freezeManifest, userInput, taskBindings, handedOffTaskIds} = workflow;
  const reviewed = workflow.reviewRounds.at(-1);
  let testPilot: BotVerification | undefined;
  if (
    workflow.status === 'handed_off' &&
    workflow.humanConfirmed &&
    workflow.integrity?.ok &&
    workflow.repoId &&
    sessionId &&
    userInput?.sessionId === sessionId &&
    userInput.digest &&
    freezeManifest?.sourceDigest === userInput.digest &&
    freezeManifest.effectiveDigest &&
    reviewed?.outcome === 'approved' &&
    reviewed.round === freezeManifest.reviewRound &&
    taskBindings?.length &&
    taskBindings.length === handedOffTaskIds.length &&
    new Set(taskBindings.map(b => b.taskId)).size === taskBindings.length &&
    new Set(taskBindings.map(b => b.code)).size === taskBindings.length &&
    taskBindings.every(
      binding =>
        binding.frozenAt === freezeManifest.frozenAt &&
        handedOffTaskIds.includes(binding.taskId),
    )
  ) {
    // Keep the capability in memory. CLI arguments and persisted JSON cannot grant it.
    const suites = new Set([...plan.suites.values()].map(suiteKey));
    testPilot = suite => !suite.double && suites.has(suiteKey(suite));
  }
  return {...plan, testPilot};
}

export function testPilotOptedOut() {
  const setting = process.env.HARNESSLESS_ALLOW_TRUSTED_TESTPILOT;
  return setting !== undefined && setting !== '1';
}

export function testPilotEnabled(permit?: BotVerification, suite?: Suite) {
  return (
    process.env.HARNESSLESS_ALLOW_TRUSTED_TESTPILOT === '1' ||
    (!testPilotOptedOut() &&
      typeof permit === 'function' &&
      (!suite || permit(suite)))
  );
}

export function requireTrustedTestPilot(
  permit?: BotVerification,
  suite?: Suite,
) {
  if (!testPilotEnabled(permit, suite))
    throw Error(
      testPilotOptedOut()
        ? '宿主明确禁用了本地 TestPilot。已保留候选与验收记录。'
        : 'TestPilot 未找到当前项目已确认、冻结并派发的测试计划。已保留候选与验收记录。',
    );
}
