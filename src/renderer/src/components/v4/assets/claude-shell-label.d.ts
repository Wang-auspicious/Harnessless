import type {CSSProperties} from 'react';
interface Label {
  verb: string;
  runningVerb: string;
  failedVerb?: string;
  meta?: string;
  metaIsCode?: boolean;
  runningLabel?: string;
  doneLabel?: string;
  failedLabel?: string;
  neutralLabel?: string;
  doneLabelNeedsBackgroundConfirmation?: boolean;
}
export function shippedShellLabel(
  intl: {
    formatMessage(
      msg: {defaultMessage: string},
      values?: Record<string, string>,
    ): string;
  },
  tool: object,
): Label;
export function cleanLabel(text: string): string;
export function outputView(
  tool: object,
  output?: string,
): {text: string; exitCode?: number; state?: string};
export function hasAnsi(text: string): boolean;
export function ansiRuns(text: string): {text: string; style: object}[];
export function ansiStyle(
  style: object,
  palette: undefined,
  text: string,
): CSSProperties | undefined;
export function diffKind(command: string): string;
export function diffRuns(
  text: string,
  mode: string,
): {text: string; style?: CSSProperties}[] | null;
