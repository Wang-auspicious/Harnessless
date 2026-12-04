import {parseFileImportsAndExports} from '../../core/codebase-probe.ts';
import type {RepositoryEntry} from '../../../shared/types.ts';
import type {ConsistencyFinding} from './contracts.ts';
import type {EngineeringDesign} from './design.ts';
import {gitRead} from './source-baseline.ts';

export interface SourceContract {
  readonly path: string;
  readonly kind: 'symbol' | 'parameter' | 'route' | 'field';
  readonly name: string;
  readonly symbol?: string;
  readonly method?: string;
  readonly operation: 'retain' | 'add' | 'modify' | 'remove';
}

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');

function locateContract(contract: SourceContract, text: string): boolean {
  const name = escapeRegex(contract.name);
  if (contract.kind === 'symbol') {
    return (
      parseFileImportsAndExports(contract.path, text).exports.includes(
        contract.name,
      ) ||
      new RegExp(
        '(?:^|\\s)(?:class|def|function|interface|type|const)\\s+' +
          name +
          '(?![\\w$])',
        'm',
      ).test(text)
    );
  }
  if (contract.kind === 'parameter') {
    const symbol = escapeRegex(contract.symbol!);
    const signature = new RegExp(
      '(?:\\b(?:def|function)\\s+' +
        symbol +
        '|\\b' +
        symbol +
        '\\s*=\\s*(?:async\\s*)?)\\s*\\(([^)]*)\\)',
    ).exec(text);
    return Boolean(
      signature &&
      new RegExp('(?:^|[,\\s*])' + name + '(?=\\s*[:=,]|\\s*$)').test(
        signature[1]!,
      ),
    );
  }
  if (contract.kind === 'route') {
    return new RegExp(
      '\\.' +
        escapeRegex(contract.method!.toLowerCase()) +
        '\\s*\\(\\s*[\'"]' +
        name +
        '[\'"]',
    ).test(text);
  }
  return new RegExp(
    '(?:^|[,{;\\s])[\'"]?' + name + '[\'"]?\\s*\\??\\s*:',
    'm',
  ).test(text);
}

/** Checks a previous design against a specific Git tree without executing repository code. */
export function checkHistoricalSource(
  repo: RepositoryEntry,
  revision: string,
  design: EngineeringDesign | undefined,
  knownTestFiles: readonly {id: string; path: string}[],
): Omit<ConsistencyFinding, 'id'>[] {
  const findings: Omit<ConsistencyFinding, 'id'>[] = [];
  const blobs = new Map<string, string | null>();
  const read = (path: string) => {
    if (!blobs.has(path)) {
      blobs.set(path, gitRead(repo.localPath, ['show', revision + ':' + path]));
    }
    return blobs.get(path) ?? null;
  };
  const issue = (
    description: string,
    owner: ConsistencyFinding['owner'],
    ref: string,
    path: string,
  ) => {
    findings.push({
      category: 'source',
      severity: 'warning',
      confidence: 'medium',
      description,
      owner,
      evidenceRefs: [ref, 'source/' + repo.id + '/' + path],
      action:
        'Confirm drift against the committed source before choosing an authoritative contract.',
    });
  };
  for (const element of design?.elements ?? []) {
    for (const contract of element.sourceContracts ?? []) {
      const text = read(contract.path);
      const expected = contract.operation !== 'remove';
      const found = text !== null && locateContract(contract, text);
      if (found !== expected) {
        issue(
          (expected
            ? 'Static source check could not locate '
            : 'Static source check located a contract planned for removal: ') +
            contract.kind +
            ' ' +
            contract.name +
            ' in ' +
            contract.path +
            '.',
          'dev_lead',
          element.id,
          contract.path,
        );
      }
    }
    const plannedRemovalPaths = new Set(
      (element.sourceContracts ?? [])
        .filter(contract => contract.operation === 'remove')
        .map(contract => contract.path),
    );
    for (const path of element.files) {
      if (
        !path.includes('*') &&
        !plannedRemovalPaths.has(path) &&
        gitRead(repo.localPath, ['cat-file', '-t', revision + ':' + path]) ===
          null
      ) {
        issue(
          'Historical design path is absent at the current revision.',
          'software_design',
          element.id,
          path,
        );
      }
    }
  }
  for (const {id, path} of knownTestFiles) {
    if (
      gitRead(repo.localPath, ['cat-file', '-t', revision + ':' + path]) ===
      null
    ) {
      issue(
        'A previously executed test file is absent at the current revision.',
        'qa_lead',
        id,
        path,
      );
    }
  }
  return findings;
}
